import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeSchematic } from '../archivox';
import { blockState } from '../archivox/exchange-common';
import { AssetLibraryStore, MemoryLibraryBackend, parseOwfPart } from './index';

const sample = {
  schema: 'owf-part-v1',
  id: 'sunrise',
  source_format: 'schem',
  bucket: 'small_buildings',
  size: [3, 2, 4],
  front_axis: '-X',
  part_role: 'house',
  expert: 'none',
  style_tags: ['urban'],
  quality_score: 4,
  front_facing_visible: 'uncertain',
  issues: ['看不到入口'],
  roof_type: 'flat',
  text: {
    zh: '自制的街边小屋',
    en_short: 'A small street house',
    en_detailed: 'A simple small house on the street',
  },
  palette: [
    { id: 'minecraft:air', properties: {} },
    { id: 'minecraft:oak_stairs', properties: { facing: 'south', waterlogged: false } },
    { id: 'minecraft:redstone_wire', properties: { power: 2 } },
  ],
  blocks: [
    [2, 0, 1, 1],
    [0, 1, 3, 2],
  ],
};
const file = (v: unknown) => new File([JSON.stringify(v)], 'unit.owfpart.json');
const library = () => new AssetLibraryStore(new MemoryLibraryBackend());

describe('OWF part library import', () => {
  it('preserves XYZ, Java states and the source axis in an exact version, keeping the source untouched', async () => {
    const store = library();
    const original = file(sample);
    const ref = (await store.addAsset(original)).version;
    expect(ref).toMatchObject({
      format: 'schem',
      platform: 'java',
      size: sample.size,
      part: { frontAxis: '-X', entryPoint: null, issues: sample.issues },
    });
    const doc = await decodeSchematic(await store.getOriginalBytes(ref));
    expect(doc.blocks).toEqual([
      { x: 2, y: 0, z: 1, state: 'minecraft:oak_stairs[facing=south,waterlogged=false]' },
      { x: 0, y: 1, z: 3, state: 'minecraft:redstone_wire[power=2]' },
    ]);
    const { bytes } = await store.toAssetPayload(ref);
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('OWS1');
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    const at = (slot: number) => view.getUint16(8 + view.getUint32(4, true) + slot * 2, true);
    expect([at(0), at(5), at(21)]).toEqual([0, 1, 2]);
    expect(await original.text()).toBe(JSON.stringify(sample));
    ref.part!.issues.length = 0;
    const next = await store.createVersion(ref.assetId, file({ ...sample, front_axis: 'unknown' }));
    expect(next.version.part?.frontAxis).toBe('unknown');
    expect((await store.getVersion(ref)).version.part?.issues).toEqual(sample.issues);
    expect((await store.getVersion(ref)).version.part?.frontAxis).toBe('-X');
    expect((await store.listAssets({ search: '街边' })).total).toBe(1);
    expect((await store.listAssets({ tag: 'urban' })).total).toBe(1);
    expect(await store.toContractRecord(ref.assetId)).not.toHaveProperty('part');
  });

  it('keeps good lines, names each failure and continues to a standalone item', async () => {
    const store = library();
    const row = JSON.stringify(sample);
    const oversized = JSON.stringify({ ...sample, id: 'oversized', size: [64, 17, 64] });
    const result = await store.addBatch([
      new File([['', row, '{', oversized, row].join('\r\n')], 'set.jsonl'),
      file({ ...sample, id: 'separate' }),
    ]);
    expect(result.added.map((v) => v.version.part?.id)).toEqual(['sunrise', 'separate']);
    expect(result.failed.map((v) => v.name)).toEqual(
      [3, 4, 5].map((n) => `set.jsonl · 第 ${n} 行`),
    );
    expect(result.failed.map((v) => v.reason)).toEqual([
      expect.stringContaining('JSON'),
      expect.stringContaining('65,536'),
      expect.stringContaining('重复编号'),
    ]);
    expect((await store.listAssets()).total).toBe(2);
  });

  it('stops between records without discarding a committed asset', async () => {
    const store = library();
    const stop = new AbortController();
    const rows = [sample, { ...sample, id: 'next' }].map((x) => JSON.stringify(x)).join('\n');
    const result = await store.addBatch(
      [new File([rows], 'x.jsonl'), file(sample)],
      () => stop.abort(),
      stop.signal,
    );
    expect(result.added).toHaveLength(1);
    expect(result.failed).toHaveLength(0);
    expect((await store.listAssets()).total).toBe(1);
  });

  it.each([
    { schema: 'other' },
    { size: [513, 2, 4] },
    { size: [1.5, 2, 4] },
    {
      core_bounds: [
        [0, 0, 0],
        [3, 1, 3],
      ],
    },
    {
      core_bounds: [
        [0, 1, 0],
        [2, 0, 3],
      ],
    },
    { overhang: [0, -1, 0, 0, 0, 0] },
    { blocks: [[1, 1, 1, 0]] },
    { blocks: [[2, 1, 1, 3]] },
    { blocks: [[3, 0, 0, 1]] },
    { blocks: [[0, -1, 1, 1]] },
    {
      blocks: [
        [0, 0, 0, 1],
        [0, 0, 0, 2],
      ],
    },
    { blocks: [] },
    { palette: sample.palette.slice(1) },
    {
      palette: [
        sample.palette[0],
        { id: 'minecraft:stone', properties: { a: '1,b=2' } },
        sample.palette[2],
      ],
    },
    {
      palette: [
        sample.palette[0],
        { id: 'minecraft:stone', properties: { a: 1.5 } },
        sample.palette[2],
      ],
    },
    {
      palette: [
        sample.palette[0],
        { id: 'minecraft:stone', properties: {}, entity: {} },
        sample.palette[2],
      ],
    },
    { source_format: 'mcstructure' },
    { front_axis: '+Y' },
    { id: '../path' },
    { entities: [] },
  ])('rejects unusable or lossy inputs %#', async (override) => {
    const store = library();
    await expect(store.addAsset(file({ ...sample, ...override }))).rejects.toThrow();
    expect((await store.listAssets()).total).toBe(0);
  });
});

// Local QA opt-in. Only aggregate counts are printed. Never check a private corpus into the repo.
const root = process.env.OWF_PART_QA_DIR;
it.skipIf(!root)(
  'checks standalone files against the local JSONL and the real library payload',
  async () => {
    const raw = await readFile(join(root!, 'dataset.jsonl'));
    const store = library();
    const batch = await store.addBatch([{ name: 'dataset.jsonl', bytes: raw }]);
    const rows = raw.toString('utf8').trim().split(/\r?\n/);
    let large = 0,
      checked = 0,
      unknown = 0,
      blocks = 0;
    for (const [line, row] of rows.entries()) {
      const data = JSON.parse(row);
      const part = parseOwfPart(data);
      const single = await readFile(join(root!, part.bucket, part.id + '.owfpart.json'));
      expect(JSON.stringify(JSON.parse(single.toString('utf8'))) === JSON.stringify(data)).toBe(
        true,
      );
      if (part.frontAxis === 'unknown') unknown++;
      if (part.size.reduce((a, b) => a * b, 1) > 65_536) {
        const error = batch.failed.find((f) => f.name === `dataset.jsonl · 第 ${line + 1} 行`);
        expect(
          !!error &&
            error.reason.includes(part.id) &&
            error.reason.includes(part.size.join('×')) &&
            error.reason.includes('65,536'),
        ).toBe(true);
        await expect(
          library().addAsset({ name: 'sample.owfpart.json', bytes: single }),
        ).rejects.toThrow('65,536');
        large++;
        continue;
      }
      const fromLine = batch.added.find((a) => a.version.part?.id === part.id)!;
      expect(!!fromLine).toBe(true);
      const ref = (await library().addAsset({ name: 'sample.owfpart.json', bytes: single }))
        .version;
      expect(ref.digest === fromLine.version.digest).toBe(true);
      const doc = await decodeSchematic(await store.getOriginalBytes(fromLine.version));
      expect(doc.blocks.length).toBe(part.blocks.length);
      const expected = new Map(
        part.blocks.map(([x, y, z, i]) => [
          `${x},${y},${z}`,
          blockState(part.palette[i]!.id, part.palette[i]!.properties),
        ]),
      );
      expect(doc.blocks.every((b) => expected.get(`${b.x},${b.y},${b.z}`) === b.state)).toBe(true);
      expect((await store.toAssetPayload(fromLine.version)).format).toBe('schem');
      checked++;
      blocks += part.blocks.length;
    }
    console.info({
      total: rows.length,
      unknown,
      large,
      checked,
      blocks,
      failed: batch.failed.length,
    });
    expect(batch.failed.length).toBe(large);
    expect(batch.added.length).toBe(checked);
  },
  120_000,
);
