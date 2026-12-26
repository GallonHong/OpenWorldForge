import { expect, it } from 'vitest';
import { Int8, Int32, write } from 'nbtify';
import { fileInput, chunkCoords } from '../voxels';
import { decodeSchematic } from '../archivox';
import { crop, encodePart, sourceBlocks, type Snapshot } from '../extraction';
import { digest, openWorldSource } from './source';
import { describeObservation } from './preflight';
import { validateObservation, type ExtractionSelection } from './extraction';

const signal = new AbortController().signal;
function file(path: string, bytes: Uint8Array) {
  const f = new File([new Uint8Array(bytes)], path.split('/').at(-1)!, { lastModified: 8 });
  return Object.defineProperty(f, 'webkitRelativePath', { value: '镇/' + path });
}

async function level(dataVersion?: number, name?: string) {
  return file(
    'level.dat',
    await write(
      {
        Data: {
          ...(dataVersion === undefined ? {} : { DataVersion: new Int32(dataVersion) }),
          ...(name ? { Version: { Name: name } } : {}),
          LevelName: '河湾',
          SpawnX: new Int32(-513),
          SpawnZ: new Int32(-1),
        },
      },
      { rootName: '', endian: 'big', compression: 'gzip' },
    ),
  );
}

// A zlib-compressed, pre-flattening chunk in the last slot of r.-2.-1.mca.
// Only check transport here. Java block decoding belongs to the native reader.
async function negativeRegion(v: number) {
  const blocks = new Int8Array(4096);
  blocks[255] = 1;
  const payload = await write(
    {
      DataVersion: new Int32(v),
      Level: {
        xPos: new Int32(-33),
        zPos: new Int32(-1),
        Sections: [{ Y: new Int8(4), Blocks: blocks, Data: new Int8Array(2048) }],
      },
    },
    { rootName: '', endian: 'big', compression: 'deflate' },
  );
  const bytes = new Uint8Array(12288);
  const header = new DataView(bytes.buffer);
  header.setUint32(1023 * 4, 513);
  header.setUint32(8192, payload.length + 1);
  bytes[8196] = 2;
  bytes.set(payload, 8197);
  return {
    region: file('region/r.-2.-1.mca', bytes),
    bytes,
    record: bytes.slice(8192, 8197 + payload.length),
  };
}

const versions = [
  [1139, '1.12'],
  [1241, '1.12.1'],
  [1343, '1.12.2'],
] as const;
it.each(versions)(
  'keeps Java %i intact across folder, scan and single region inputs',
  async (v, name) => {
    const { region, record, bytes } = await negativeRegion(v);
    const source = await openWorldSource(
      [await level(v, v === 1139 ? undefined : name), region],
      signal,
    );
    expect(source.descriptor).toMatchObject({ platform: 'java', version: name, readOnly: true });
    expect(source.dataVersion).toBe(v);
    expect(source.warnings.join()).toContain('数字 ID');
    expect(source.spawn).toEqual([-513, -1]);
    for (const read of [source.readWindow, source.scanRecords]) {
      const window = await read(...source.spawn, signal);
      expect(window[4]).toMatchObject({ chunk: [-33, -1], status: 'loaded', record });
    }
    const standalone = await fileInput(region);
    expect(standalone.slot).toBe(1023);
    expect(chunkCoords(standalone.region!, standalone.slot!)).toBe('-33, -1');
    expect(standalone.bytes).toEqual(record);
    const scan = await source.inspectRegion([-2, -1], signal);
    expect(scan.chunks).toEqual([[-33, -1]]);
    const oldKey = await digest(
      new TextEncoder().encode(
        JSON.stringify([
          'java-overworld-v1',
          source.levelDigest,
          [-2, -1],
          bytes.length,
          [await digest(bytes)],
        ]),
      ),
    );
    expect(scan.fingerprint).not.toBe(oldKey);
  },
);

it('checks per-chunk transport even after a world upgrade, without asserting support for missing versions or snapshots', async () => {
  const { region, record } = await negativeRegion(1343);
  for (const v of [undefined, 1342, 3465]) {
    const source = await openWorldSource([await level(v), region], signal);
    expect(source.dataVersion).toBe(v);
    expect(source.warnings.join()).not.toMatch(/数字 ID|仅尝试读取现代/);
    expect((await source.readWindow(...source.spawn, signal))[4]!.record).toEqual(record);
  }
  const conflict = await openWorldSource([await level(1139, '1.20.1'), region], signal);
  expect(conflict.warnings.join()).toContain('不一致');
});

const scope: ExtractionSelection = {
  bounds: [
    [-513, 64, -1],
    [-511, 64, -1],
  ],
  subtract: [],
  mode: 'lossless',
  geometry: true,
};
function sample(dataVersion: number): Snapshot {
  return {
    source: {
      sourceId: 'fixture',
      displayName: '河湾',
      platform: 'java',
      version: '1.12.2',
      dimension: 'overworld',
      readOnly: true,
    },
    dataVersion,
    fingerprint: 'sample',
    min: scope.bounds[0],
    size: [3, 1, 1],
    cells: [
      [0, 1],
      [1, 2],
      [2, 3],
    ],
    holes: [],
    mode: 'lossless',
    geometry: true,
    palette: [
      { id: 'minecraft:air' },
      { id: 'minecraft:oak_log', properties: { axis: 'x' } },
      { id: 'minecraft:chest' },
      { id: 'owf:legacy_4095_3' },
    ],
    restricted: [
      [1, '旧版方块实体'],
      [2, '旧版未知方块'],
    ],
  };
}
it('marks restricted solids on their own candidates and keeps unknowns separate from air', () => {
  const data = { ...sample(1343), blocked: [] };
  validateObservation(data, scope);
  const row = { name: '甲', incomplete: false, parent: null, reasons: [] };
  const { items, blocked } = describeObservation(data, scope, [
    { ...row, cells: [0] },
    { ...row, name: '乙', cells: [1, 2] },
  ]);
  expect(items.find((c) => c.name === '甲')?.restricted).toBeUndefined();
  expect(items.find((c) => c.name === '乙')?.restricted).toBe(2);
  expect(blocked.map((b) => b.at)).toEqual([
    [-512, 64, -1],
    [-511, 64, -1],
  ]);
});

it.each(versions)(
  'uses flattened states only for a safe independent copy of world %i',
  async (v, name) => {
    const src = sample(v);
    src.source = { ...src.source, version: name };
    const blocks = sourceBlocks(src);
    const unsafe = crop(src, blocks, false, true);
    await expect(encodePart(src, unsafe)).rejects.toThrow('受阻');
    await expect(encodePart(src, { ...unsafe, restricted: [] })).rejects.toThrow('旧版方块');
    const safe = crop(src, [blocks[0]!], false, true);
    const check = await decodeSchematic((await encodePart(src, safe)).bytes);
    expect(check.dataVersion).toBe(3465);
    expect(check.offset).toEqual(src.min);
    expect(check.blocks.map((b) => b.state)).toEqual(['minecraft:oak_log[axis=x]']);
    expect(src.dataVersion).toBe(v);
    expect(src.source.version).toBe(name);
    await expect(encodePart(src, { ...safe, entities: [[0, 'AA==']] })).rejects.toThrow(
      '旧版方块实体',
    );
  },
);
it('does not relabel modern or editor input', async () => {
  for (const [id, v] of [
    ['editor-17', 1343],
    ['fixture', 3700],
  ] as const) {
    const src = sample(v);
    src.source = { ...src.source, sourceId: id, version: String(v) };
    const part = crop(src, [sourceBlocks(src)[0]!], false, true);
    expect((await decodeSchematic((await encodePart(src, part)).bytes)).dataVersion).toBe(v);
  }
});
