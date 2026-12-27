import { expect, it, vi, beforeEach } from 'vitest';
import { write, Int32 } from 'nbtify';
import {
  ZipWriter,
  Uint8ArrayWriter,
  Uint8ArrayReader,
} from '@zip.js/zip.js/lib/zip-core-native.js';
import type { EditStatus } from '../voxels';
import { openWorldSource } from '../world-browser/source';
import { discoverWorlds } from '../world-browser/world-discovery';
import { exportWorldCopy } from './index';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: rpc }));
const live = new AbortController().signal;
function file(name: string, data: Uint8Array) {
  return Object.defineProperty(
    new File([new Uint8Array(data)], name.split('/').at(-1)!, { lastModified: 123 }),
    'webkitRelativePath',
    { value: 'Sample/' + name },
  );
}
async function sample() {
  const level = await write(
    { Data: { DataVersion: new Int32(3465), LevelName: 'Copy sample' } },
    { compression: 'gzip', rootName: '', endian: 'big' },
  );
  const files = [
    file('level.dat', level),
    file('region/r.0.0.mca', new Uint8Array(4 * 1024 * 1024 + 8192)),
    file('DIM-1/data/opaque.x', Uint8Array.of(6, 7, 8)),
  ];
  return files;
}
async function status(files: File[]) {
  const { descriptor } = await openWorldSource(files, live);
  return {
    token: 45,
    revision: 3,
    pending: 0,
    worldProject: {
      source: { sourceId: descriptor.sourceId, bedrock: false },
      changed: [[[0, 64, 0], 'minecraft:gold_block']],
    },
  } as EditStatus;
}
function header(data: Uint8Array) {
  const len = new DataView(data.buffer, data.byteOffset, 4).getUint32(0, true);
  return JSON.parse(new TextDecoder().decode(data.subarray(4, len + 4)));
}
const success = { path: 'copy', regions: 1, changed: 1, files: 3, bedrock: false };
beforeEach(() =>
  rpc
    .mockReset()
    .mockImplementation(async (name) =>
      name === 'begin_world_export' ? 7 : name === 'finish_world_export' ? success : undefined,
    ),
);
it('发送分段快照并复核，保留未知成员，命令不允许指定目标或编辑格', async () => {
  const files = await sample(),
    edit = await status(files);
  expect(await exportWorldCopy(files, edit, live)).toEqual(success);
  expect(rpc.mock.calls[0]?.[1].request).toEqual({
    sourceId: edit.worldProject!.source.sourceId,
    token: 45,
    revision: 3,
    files: 3,
    bytes: files.reduce((sum, f) => sum + f.size, 0),
  });
  const parts = rpc.mock.calls
    .filter(([n]) => n === 'world_export_part')
    .map(([, data]) => header(data));
  expect(parts.map((p) => [p.path, p.offset])).toEqual([
    ['level.dat', 0],
    ['region/r.0.0.mca', 0],
    ['region/r.0.0.mca', 4194304],
    ['DIM-1/data/opaque.x', 0],
  ]);
  expect(parts.every((p) => p.checksum.length === 64)).toBe(true);
  expect(rpc.mock.calls.at(-1)).toEqual(['finish_world_export', { job: 7 }]);
});
it('ZIP 选中根目录解包为相对路径，外层说明不写入存档', async () => {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  for (const f of await sample())
    await writer.add(
      f.webkitRelativePath,
      new Uint8ArrayReader(new Uint8Array(await f.arrayBuffer())),
    );
  await writer.add('readme.md', new Uint8ArrayReader(Uint8Array.of(4)));
  const files = [file('world.zip', await writer.close())];
  await exportWorldCopy(files, await status(files), live);
  const paths = rpc.mock.calls
    .filter(([n]) => n === 'world_export_part')
    .map(([, data]) => header(data).path);
  expect(paths).toEqual([
    'level.dat',
    'region/r.0.0.mca',
    'region/r.0.0.mca',
    'DIM-1/data/opaque.x',
  ]);
});
it('异源和未提交预览不启动复制，取消和传输错误会清理暂存', async () => {
  const files = await sample(),
    edit = await status(files);
  await expect(exportWorldCopy(files, { ...edit, pending: 1 }, live)).rejects.toThrow('预览');
  const wrong = structuredClone(edit);
  wrong.worldProject!.source.sourceId = 'x';
  await expect(exportWorldCopy(files, wrong, live)).rejects.toThrow('来源不一致');
  expect(rpc).not.toHaveBeenCalled();
  const controller = new AbortController();
  await expect(
    exportWorldCopy(files, edit, controller.signal, (message) => {
      if (message.startsWith('复制独立')) controller.abort();
    }),
  ).rejects.toThrow();
  expect(rpc).toHaveBeenCalledWith('cancel_world_export', { job: 7 });
  expect(rpc).not.toHaveBeenCalledWith('finish_world_export', expect.anything());
  rpc.mockImplementation(async (name) => {
    if (name === 'world_export_part') throw Error('disk full');
    return 9;
  });
  await expect(exportWorldCopy(files, edit, live)).rejects.toThrow('disk full');
  expect(rpc).toHaveBeenCalledWith('cancel_world_export', { job: 9 });
});
it('同长度源内容在分段复制后改变也必须拒绝发布', async () => {
  const files = await sample(),
    edit = await status(files);
  let changed = false;
  const raw = files[2]!;
  const slice = raw.slice.bind(raw);
  raw.slice = (...args) => (changed ? new Blob([Uint8Array.of(7, 8, 9)]) : slice(...args));
  await expect(
    exportWorldCopy(files, edit, live, (message) => {
      if (message.startsWith('复核来源')) changed = true;
    }),
  ).rejects.toThrow('发生变化');
  expect(rpc.mock.calls.at(-1)).toEqual(['cancel_world_export', { job: 7 }]);
});
it('多世界 ZIP 只发送选中存档，排除同级世界及其下嵌套备份', async () => {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  const [level] = await sample();
  for (const root of ['first', 'selected', 'selected/backup']) {
    await writer.add(
      root + '/level.dat',
      new Uint8ArrayReader(new Uint8Array(await level!.arrayBuffer())),
    );
    await writer.add(root + '/region/r.0.0.mca', new Uint8ArrayReader(new Uint8Array(8192)));
    await writer.add(
      root + '/tag-' + root.split('/').at(-1),
      new Uint8ArrayReader(Uint8Array.of(1)),
    );
  }
  const choices = await discoverWorlds([file('multi.zip', await writer.close())], live);
  expect(choices).toHaveLength(3);
  const files = choices.find((c) => c.root === 'selected/')!.files;
  await exportWorldCopy(files, await status(files), live);
  expect(
    rpc.mock.calls.filter(([n]) => n === 'world_export_part').map(([, data]) => header(data).path),
  ).toEqual(['level.dat', 'region/r.0.0.mca', 'tag-selected']);
});
it('最后一次回读前取消不会进入发布命令', async () => {
  const files = await sample();
  const c = new AbortController();
  await expect(
    exportWorldCopy(files, await status(files), c.signal, (message) => {
      if (message.startsWith('核对修改区')) c.abort();
    }),
  ).rejects.toThrow();
  expect(rpc).not.toHaveBeenCalledWith('finish_world_export', expect.anything());
  expect(rpc).toHaveBeenCalledWith('cancel_world_export', { job: 7 });
});
it('基岩来源只核验身份，数据库沿副本命令按 4 MiB 分段发送', async () => {
  const nbt = await write(
    { StorageVersion: new Int32(10) },
    { endian: 'little', rootName: '', compression: null, bedrockLevel: false },
  );
  const level = new Uint8Array(8 + nbt.length);
  const head = new DataView(level.buffer);
  head.setUint32(0, 10, true);
  head.setUint32(4, nbt.length, true);
  level.set(nbt, 8);
  const mb = 1024 * 1024;
  const files = [
    file('level.dat', level),
    file('db/CURRENT', new TextEncoder().encode('MANIFEST-000001\n')),
    file('db/MANIFEST-000001', Uint8Array.of(1)),
    file('db/000002.ldb', new Uint8Array(16 * mb + 7)),
  ];
  const edit = await status(files);
  edit.worldProject!.source.bedrock = true;
  await exportWorldCopy(files, edit, live);
  const parts = rpc.mock.calls
    .filter(([name]) => name === 'world_export_part')
    .map(([, data]) => header(data))
    .filter((p) => p.path === 'db/000002.ldb');
  expect(parts.map((p) => p.offset)).toEqual([0, 4 * mb, 8 * mb, 12 * mb, 16 * mb]);
  expect(
    rpc.mock.calls.every(([name]) =>
      ['begin_world_export', 'world_export_part', 'finish_world_export'].includes(name),
    ),
  ).toBe(true);
});
