import { expect, it, vi } from 'vitest';
import { Int32, write } from 'nbtify';
import {
  ZipWriter,
  Uint8ArrayWriter,
  Uint8ArrayReader,
} from '@zip.js/zip.js/lib/zip-core-native.js';
import { discoverWorlds } from './world-discovery';
import { openWorldSource } from './source';
import {
  readWorldDrop,
  isWorldFile,
} from '../../../../apps/desktop/src/world-browser/world-launch';

const signal = new AbortController().signal;
function file(path: string, data: Uint8Array) {
  return Object.defineProperty(
    new File([new Uint8Array(data)], path.split('/').at(-1)!, { lastModified: 123 }),
    'webkitRelativePath',
    { value: path },
  );
}
async function level(name: string) {
  return write(
    {
      Data: {
        DataVersion: new Int32(3465),
        LevelName: name,
        SpawnX: new Int32(13),
        SpawnZ: new Int32(-3),
      },
    },
    { rootName: '', endian: 'big', compression: 'gzip' },
  );
}
async function world(prefix: string, title: string, region = 0) {
  return [
    file(prefix + '/level.dat', await level(title)),
    file(prefix + '/region/r.' + region + '.0.mca', new Uint8Array(8192)),
  ];
}
async function zip(files: File[]) {
  const archive = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  for (const f of files)
    await archive.add(
      f.webkitRelativePath,
      new Uint8ArrayReader(new Uint8Array(await f.arrayBuffer())),
    );
  return new File([new Uint8Array(await archive.close())], 'saves.zip');
}
it('selects one authorized root, without reading region data or merging a nested save', async () => {
  const a = await world('saves/city', '同名', -1);
  const b = await world('saves/city/backup', '同名', 2);
  const blocked = [
    file('saves/broken/level.dat', new Uint8Array(5)),
    file('saves/broken/region/r.0.0.mca', new Uint8Array(8192)),
  ];
  const read = vi.spyOn(a[1]!, 'slice');
  const rows = await discoverWorlds([...a, ...b, ...blocked], signal);
  expect(read).not.toHaveBeenCalled();
  expect(rows.map((r) => r.label)).toEqual(['同名', '同名', 'broken']);
  expect(rows[2]!.issue).toBeTruthy();
  expect((await openWorldSource(rows[0]!.files, signal)).regions).toEqual([[-1, 0]]);
  expect((await openWorldSource(rows[1]!.files, signal)).regions).toEqual([[2, 0]]);
  expect(rows[1]!.files).toHaveLength(2);
  const controller = new AbortController();
  controller.abort();
  await expect(discoverWorlds(a, controller.signal)).rejects.toThrow();
});
it('binds identical archive worlds to independent roots while retaining the unselected-source rejection', async () => {
  const base = await world('root', '同名');
  const copy = base.map((f) => [f.webkitRelativePath.replace('root/', 'root/sub/'), f] as const);
  const archive = await zip([
    ...base,
    ...(await Promise.all(
      copy.map(async ([name, f]) => file(name, new Uint8Array(await f.arrayBuffer()))),
    )),
  ]);
  expect(isWorldFile(archive)).toBe(true);
  await expect(openWorldSource([archive], signal)).rejects.toThrow('多个世界');
  const rows = await discoverWorlds([archive], signal);
  expect(rows).toHaveLength(2);
  const first = await openWorldSource([...rows[0]!.files], signal);
  const second = await openWorldSource(rows[1]!.files, signal);
  expect(first.descriptor.sourceId).not.toBe(second.descriptor.sourceId);
  expect(first.regions).toEqual([[0, 0]]);
  expect((await openWorldSource(rows[0]!.files, signal)).descriptor.sourceId).toBe(
    first.descriptor.sourceId,
  );
  await expect(openWorldSource([archive], signal)).rejects.toThrow('多个世界');
});
it('reads all drag batches, preserves subfolders, supports plain files and rejects missing grants', async () => {
  const data = (name: string) => new File(['file'], name);
  const leaf = (name: string) => ({
    name,
    isFile: true,
    isDirectory: false,
    file: (cb: (f: File) => void) => cb(data(name)),
  });
  const dir = (name: string, entries: unknown[]) => ({
    name,
    isFile: false,
    isDirectory: true,
    createReader() {
      let i = 0;
      return {
        readEntries: (cb: (entries: unknown[]) => void) =>
          cb(i === entries.length ? [] : [entries[i++]]),
      };
    },
  });
  const transfer = {
    items: [
      {
        kind: 'file',
        webkitGetAsEntry: () =>
          dir('town', [leaf('level.dat'), dir('region', [leaf('r.0.0.mca')])]),
        getAsFile: () => null,
      },
    ],
  } as unknown as DataTransfer;
  expect((await readWorldDrop(transfer)).map((f) => f.webkitRelativePath)).toEqual([
    'town/level.dat',
    'town/region/r.0.0.mca',
  ]);
  const plain = data('current.owfedit');
  expect(await readWorldDrop({ files: [plain] } as unknown as DataTransfer)).toEqual([plain]);
  const denied = {
    items: [{ kind: 'file', webkitGetAsEntry: () => null, getAsFile: () => null }],
  } as unknown as DataTransfer;
  await expect(readWorldDrop(denied)).rejects.toThrow('授权');
});
