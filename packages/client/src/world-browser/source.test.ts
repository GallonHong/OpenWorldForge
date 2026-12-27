import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import { Int32, write } from 'nbtify';
import {
  ZipReader,
  BlobReader,
  ZipWriter,
  Uint8ArrayWriter,
  Uint8ArrayReader,
} from '@zip.js/zip.js/lib/zip-core-native.js';
import { openWorldSource, sourceLimits } from './source';
import { indexSource } from './source-input';

function file(path: string, body: Uint8Array | string = '') {
  return Object.defineProperty(
    new File([typeof body === 'string' ? body : new Uint8Array(body)], path.split('/').at(-1)!, {
      lastModified: 100,
    }),
    'webkitRelativePath',
    { value: path },
  );
}
async function javaLevel() {
  const bytes = await write(
    {
      Data: {
        DataVersion: new Int32(3465),
        LevelName: '小镇',
        SpawnX: new Int32(-1),
        SpawnZ: new Int32(512),
      },
    },
    { rootName: '', endian: 'big', compression: 'gzip' },
  );
  return file('town/level.dat', bytes);
}
function mca(name: string, rows: [number, number][] = [], size = 1) {
  const bytes = new Uint8Array(8192 + 4096 * rows.length * size);
  const data = new DataView(bytes.buffer);
  for (const [i, [slot, marker]] of rows.entries()) {
    const sector = 2 + i * size;
    data.setUint32(slot * 4, sector * 256 + size);
    data.setUint32(sector * 4096, marker < 0 ? 0xff_ffff : 4096 * size - 4);
    bytes[sector * 4096 + 4] = 2;
    bytes[sector * 4096 + 5] = marker;
  }
  return file('town/region/' + name, bytes);
}
const signal = new AbortController().signal;
it('reads only requested Java header and record ranges across -1, 0, 511 and 512 seams', async () => {
  const west = mca('r.-1.0.mca', [[31, 11]]);
  const center = mca('r.0.0.mca', [
    [0, 22],
    [31, 33],
    [32, -1],
  ]);
  const east = mca('r.1.0.mca', [[0, 44]]);
  const spy = vi.spyOn(center, 'slice');
  const input = await openWorldSource(
    [
      await javaLevel(),
      west,
      center,
      east,
      file('town/DIM-1/region/r.0.0.mca'),
      file('town/DIM1/region/r.0.0.mca'),
      file('town/dimensions/demo/void/region/r.0.0.mca'),
      file('town/poi/r.0.0.mca'),
      file('town/session.lock'),
    ],
    signal,
  );
  expect(input.spawn).toEqual([-1, 512]);
  expect(input.descriptor.displayName).toBe('小镇');
  expect(input.dimensions).toEqual(['overworld', 'nether', 'end', 'demo:void']);
  expect(input.regions).toEqual([
    [-1, 0],
    [0, 0],
    [1, 0],
  ]);
  expect(input.warnings.join()).toContain('锁');
  expect(spy).not.toHaveBeenCalled();
  for (const [x, marker] of [
    [-1, 11],
    [0, 22],
    [511, 33],
    [512, 44],
  ] as const) {
    const result = await input.readWindow(x, 0, signal);
    expect(result).toHaveLength(9);
    expect(result[4]!.record?.[5]).toBe(marker);
    expect(result[4]!.record?.length).toBe(4096);
  }
  expect(spy).toHaveBeenCalledWith(0, 8192);
  expect(spy.mock.calls.every(([start, end]) => end! - start! <= 8192)).toBe(true);
  const page = await input.readWindow(0, 0, signal);
  expect(page[7]).toMatchObject({ status: 'corrupted', chunk: [0, 1] });
  expect(page[7]!.diagnostic).toContain('r.0.0.mca');
  expect(page[6]!.status).toBe('ungenerated');
  page[4]!.record![5] = 0;
  expect((await input.readWindow(0, 0, signal))[4]!.record![5]).toBe(22);
  Object.defineProperty(center, 'lastModified', { value: 5000 });
  await expect(input.readWindow(0, 0, signal)).rejects.toThrow(/变化/);
});

it('cancels a mid-read without publishing a corrupt tile, then retries', async () => {
  const controller = new AbortController();
  const entry = mca('r.0.0.mca', [[0, 1]]);
  const input = await openWorldSource([await javaLevel(), entry], signal);
  const slice = entry.slice.bind(entry);
  vi.spyOn(entry, 'slice').mockImplementationOnce((start, end) => {
    controller.abort();
    return slice(start, end);
  });
  await expect(input.readWindow(0, 0, controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(input.cacheStats().records).toBe(0);
  expect((await input.readWindow(0, 0, signal))[4]!.status).toBe('loaded');
  await expect(input.readWindow(NaN, 0, signal)).rejects.toThrow(/整数/);
});

it.each([1024, 4096])(
  'bounds visible reads for a %i-square source and ten round trips',
  async (side) => {
    const regions = [];
    for (let z = 0; z < side / 512; z++)
      for (let x = 0; x < side / 512; x++)
        regions.push(
          mca(`r.${x}.${z}.mca`, [
            [0, 1],
            [1, 2],
            [32, 3],
            [33, 4],
          ]),
        );
    const source = await openWorldSource([await javaLevel(), ...regions], signal);
    expect(source.cacheStats().headers).toBe(0);
    const first = await source.readWindow(0, 0, signal);
    expect(first[4]!.record?.[5]).toBe(1);
    expect(source.cacheStats().headers).toBe(1);
    for (let i = 0; i < 10; i++) {
      await source.readWindow(Math.min(2048, side - 512), 0, signal);
      await source.readWindow(0, 0, signal);
    }
    for (const [x, z] of source.regions) await source.readWindow(x * 512, z * 512, signal);
    const stats = source.cacheStats();
    expect(stats.headers).toBeLessThanOrEqual(sourceLimits.headers);
    expect(stats.records).toBeLessThanOrEqual(sourceLimits.records);
    expect(stats.peakBytes).toBeLessThanOrEqual(sourceLimits.recordBytes);
    if (side === 4096) expect(stats.evictions).toBeGreaterThan(0);
  },
);

async function bedrockEntries() {
  const inner = await write(
    {
      LevelName: 'Bedrock',
      StorageVersion: new Int32(10),
      SpawnX: new Int32(1),
      SpawnZ: new Int32(2),
    },
    { endian: 'little', rootName: '', compression: null, bedrockLevel: false },
  );
  const bytes = new Uint8Array(8 + inner.length);
  const header = new DataView(bytes.buffer);
  header.setUint32(0, 10, true);
  header.setUint32(4, inner.length, true);
  bytes.set(inner, 8);
  return new Map<string, Uint8Array>([
    ['level.dat', bytes],
    ['db/CURRENT', new TextEncoder().encode('MANIFEST-000001\n')],
    ['db/MANIFEST-000001', new Uint8Array([1])],
    ['db/000002.ldb', new Uint8Array([2])],
    ['db/000003.log', new Uint8Array([3])],
    ['db/LOG', new Uint8Array([4])],
  ]);
}
async function archive(rows: Map<string, Uint8Array>, symlink = false) {
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  for (const [name, bytes] of rows)
    await zip.add(name, new Uint8ArrayReader(bytes), {
      level: 0,
      ...(symlink ? { externalFileAttributes: 0xa1ff0000, versionMadeBy: 0x0314 } : {}),
    });
  return file('world.mcworld', await zip.close());
}
it('streams nested Java ZIP members through the same foreground and background readers', async () => {
  const rows = new Map<string, Uint8Array>();
  for (const input of [
    await javaLevel(),
    mca('r.-1.0.mca', [[31, 37]]),
    mca('r.0.0.mca', [[0, 61]]),
  ]) {
    rows.set(input.webkitRelativePath, new Uint8Array(await input.arrayBuffer()));
  }
  const zipped = new File([await archive(rows)], '两岸.ZIP');
  const world = await openWorldSource([zipped], signal);
  expect(world.descriptor.platform).toBe('java');
  expect(world.regions).toEqual([
    [-1, 0],
    [0, 0],
  ]);
  expect((await world.inspectRegion([-1, 0], signal)).chunks).toEqual([[-1, 0]]);
  expect((await world.readWindow(0, 0, signal)).slice(3, 5).map((t) => t.record?.[5])).toEqual([
    37, 61,
  ]);
  expect((await world.scanRecords(-1, 0, signal))[4]?.record?.[5]).toBe(37);
  const canceled = new AbortController();
  canceled.abort();
  await expect(world.readWindow(0, 0, canceled.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect((await world.readWindow(0, 0, signal))[4]?.record?.[5]).toBe(61);
});

it('shares a live ZIP member across windows and cancels only the abandoned waiter', async () => {
  const original = mca('r.0.0.mca', [[0, 83]]);
  const zip = new File(
    [
      await archive(
        new Map([[original.webkitRelativePath, new Uint8Array(await original.arrayBuffer())]]),
      ),
    ],
    'share.zip',
  );
  const index = await indexSource([zip], signal, () => {});
  try {
    const input = Array.from(index.files.values())[0]!;
    const cancelled = new AbortController();
    const old = input.openRegion!(cancelled.signal);
    const next = input.openRegion!(signal);
    const additional = input.openRegion!(signal);
    cancelled.abort();
    await expect(old).rejects.toMatchObject({ name: 'AbortError' });
    const file = await next;
    expect(await additional).toBe(file);
    expect(await input.openRegion!(signal)).toBe(file);
    expect(await file.arrayBuffer()).toEqual(await original.arrayBuffer());
  } finally {
    await index.close();
  }
});

it('validates ZIP roots and paths before decoding any world data', async () => {
  const zip = async (rows: Map<string, Uint8Array>) => new File([await archive(rows)], '地图.zip');
  const placeholder = new Uint8Array([1]);
  for (const [entries, reason] of [
    [['../level.dat'], /越界/],
    [['a/level.dat', 'b/level.dat'], /多个/],
    [['a/level.dat', 'b/region/r.0.0.mca'], /根目录/],
    [['a/level.dat', 'a/region/r.0.0.mca', 'a/db/CURRENT'], /唯一/],
  ] as const) {
    const packed = await zip(new Map(entries.map((v) => [v, placeholder])));
    await expect(openWorldSource([packed], signal)).rejects.toThrow(reason);
  }
  const data = await bedrockEntries();
  expect((await openWorldSource([await zip(data)], signal)).descriptor.platform).toBe('mcworld');
});

it('uses the same content fingerprint for a directory and nested .mcworld, excluding diagnostic logs', async () => {
  const rows = await bedrockEntries();
  const folder = await openWorldSource(
    [...rows].map(([k, v]) => file('name/' + k, v)),
    signal,
  );
  const packed = await archive(new Map([...rows].map(([k, v]) => ['nested/' + k, v])));
  const zip = await openWorldSource([packed], signal);
  expect(zip.descriptor.sourceId).toBe(folder.descriptor.sourceId);
  expect(zip.dbFiles).toEqual(folder.dbFiles);
  expect(zip.dbFiles?.size).toBe(4);
  expect(zip.dbFiles?.has('LOG')).toBe(false);
  expect(zip.spawn).toEqual([1, 2]);
  const ctrl = new AbortController();
  await expect(
    openWorldSource([packed], ctrl.signal, (t) => {
      if (t.includes('只读快照')) ctrl.abort();
    }),
  ).rejects.toMatchObject({ name: 'AbortError' });
});
it('streams a database over 64 MiB one member at a time and verifies its content without restaging', async () => {
  const rows = await bedrockEntries();
  const data = new Uint8Array(22 * 1024 * 1024);
  const inputs = [...rows].map(([k, v]) => file(k, v));
  for (const n of [4, 5, 6]) inputs.push(file(`db/00000${n}.ldb`, data));
  const parts: number[] = [];
  let pending = false;
  const src = await openWorldSource(
    inputs,
    signal,
    () => {},
    async (_, chunk) => {
      expect(pending).toBe(false);
      pending = true;
      await Promise.resolve();
      parts.push(chunk.length);
      pending = false;
    },
  );
  expect(src.stagedDb).toBe(true);
  expect(src.dbFiles?.size).toBe(0);
  expect(parts.reduce((a, b) => a + b, 0)).toBeGreaterThan(sourceLimits.db);
  expect(Math.max(...parts)).toBe(data.length);
  const verified = await openWorldSource(inputs, signal);
  expect(verified.descriptor.sourceId).toBe(src.descriptor.sourceId);
}, 15000);

it('rejects traversal, links, aliases, conflicting roots, over-budget DB files and unstable snapshots', async () => {
  const rows = await bedrockEntries();
  const one = (name: string) => new Map([[name, new Uint8Array([0])]]);
  await expect(openWorldSource([await archive(one('../level.dat'))], signal)).rejects.toThrow(
    /越界/,
  );
  await expect(openWorldSource([await archive(one('level.dat'), true)], signal)).rejects.toThrow(
    /链接/,
  );
  await expect(openWorldSource([file('a/Level.dat'), file('a/level.dat')], signal)).rejects.toThrow(
    /冲突/,
  );
  await expect(openWorldSource([file('a/level.dat'), file('b/level.dat')], signal)).rejects.toThrow(
    /多个/,
  );
  const folder = [...rows].map(([k, v]) => file(k, v));
  await expect(openWorldSource([...folder, file('level.dat_new')], signal)).rejects.toThrow(/写入/);
  const oversized = Object.defineProperty(file('db/000001.sst'), 'size', {
    value: sourceLimits.dbFile + 1,
  });
  await expect(openWorldSource([...folder, oversized], signal)).rejects.toThrow(/32 MiB/);
  const current = folder.find((f) => f.name === 'CURRENT')!;
  const first = current.slice();
  vi.spyOn(current, 'slice')
    .mockReturnValueOnce(first)
    .mockReturnValue(new Blob(['MANIFEST-000002\n']));
  await expect(openWorldSource(folder, signal)).rejects.toThrow(/变化/);
});

// Optional local verification. The checkout contains neither a world nor a machine-specific path.
const folder = process.env.OWF_WORLD_BROWSER_SAMPLE;
if (folder)
  it.each(['Harbor', 'Modern'])(
    'compares the authorized Riverbend %s Java, archive and directory inputs',
    async (name) => {
      const base = join(folder, 'Riverbend-' + name);
      const root = base + '-Java';
      const input = [
        'level.dat',
        ...readdirSync(join(root, 'region')).map((s) => 'region/' + s),
      ].map((path) => file(path, readFileSync(join(root, path))));
      const signal = new AbortController().signal;
      const java = await openWorldSource(input, signal);
      expect(java.descriptor.platform).toBe('java');
      expect(java.regions.length).toBeGreaterThan(0);
      const chunks = await java.readWindow(...java.spawn, signal);
      expect(chunks.some((c) => c.status === 'loaded')).toBe(true);
      expect(chunks.some((c) => c.status === 'corrupted')).toBe(false);
      const zip = file(name + '.mcworld', readFileSync(base + '.mcworld'));
      const archive = await openWorldSource([zip], signal);
      const reader = new ZipReader(new BlobReader(zip), { useWebWorkers: false });
      const files: File[] = [];
      for (const entry of await reader.getEntries()) {
        if (!entry.directory)
          files.push(file('world/' + entry.filename, await entry.getData(new Uint8ArrayWriter())));
      }
      await reader.close();
      const directory = await openWorldSource(files, signal);
      expect(archive.descriptor.sourceId).toBe(directory.descriptor.sourceId);
      expect(archive.dbFiles).toEqual(directory.dbFiles);
      expect(archive.spawn).toEqual(java.spawn);
      expect(archive.descriptor.version).toMatch(/^1\./);
      expect(java.descriptor.version).toMatch(/^1\./);
    },
  );
it('rejects a damaged stored member and a manifest that references a missing file', async () => {
  const contents = await bedrockEntries();
  const input = await archive(contents);
  const raw = new Uint8Array(await input.arrayBuffer());
  const view = new DataView(raw.buffer);
  const start = 30 + view.getUint16(26, true) + view.getUint16(28, true);
  raw[start] = raw[start]! ^ 1;
  await expect(openWorldSource([file('bad.mcworld', raw)], signal)).rejects.toThrow(/损坏/);
  contents.delete('db/MANIFEST-000001');
  await expect(openWorldSource([await archive(contents)], signal)).rejects.toThrow(/MANIFEST/);
});
it('keeps a byte budget even if 17 large records would fit in the count budget', async () => {
  const files = Array.from({ length: 17 }, (_, i) => mca(`r.${i}.0.mca`, [[0, 1]], 255));
  const source = await openWorldSource([await javaLevel(), ...files], signal);
  for (const [x, z] of source.regions) await source.readWindow(x * 512, z * 512, signal);
  expect(source.cacheStats().evictions).toBeGreaterThan(0);
  expect(source.cacheStats().bytes).toBeLessThanOrEqual(sourceLimits.recordBytes);
});
it('rejects overlapping sectors and truncation separately from empty slots', async () => {
  const bytes = new Uint8Array(await mca('r.0.0.mca', [[0, 1]]).arrayBuffer());
  new DataView(bytes.buffer).setUint32(4, 513);
  const source = await openWorldSource(
    [
      await javaLevel(),
      file('town/region/r.0.0.mca', bytes),
      file('town/region/r.-1.0.mca', 'bad'),
    ],
    signal,
  );
  const result = await source.readWindow(0, 0, signal);
  expect(result[4]!.diagnostic).toContain('重叠');
  expect(result[5]!.diagnostic).toContain('重叠');
  expect(result[3]!.diagnostic).toContain('表头');
  expect(result[7]!.status).toBe('ungenerated');
});
