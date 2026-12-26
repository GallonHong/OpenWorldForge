import { describe, it, expect } from 'vitest';
import { createSchematic, encodeSchematic, decodeSchematic } from '../archivox';
import { AssetLibraryStore, MemoryLibraryBackend } from '../library';
import {
  facadeIndex,
  facadeProjection,
  proposeFacade,
  facadePart,
  styledBlocks,
  canLabel,
} from './facade';
import { pointInPart } from './annotations';
import { transformLocalToWorld } from './instances';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

function shop() {
  const doc = createSchematic({ width: 7, height: 6, length: 5 });
  for (let x = 0; x < 7; x++)
    for (let y = 0; y < 6; y++)
      for (let z = 0; z < 5; z++) {
        if (x !== 0 && x !== 6 && y !== 0 && y !== 5 && z !== 0 && z !== 4) continue;
        const state = x === 3 && y === 2 && z === 4 ? 'minecraft:glass' : 'minecraft:oak_planks';
        doc.blocks.push({ x, y, z, state });
      }
  doc.blocks.push({ x: 2, y: 1, z: 2, state: 'minecraft:oak_planks' });
  return doc;
}

describe('surface labels are local to an exact asset version', () => {
  it('keeps the shared wall between two stores and the visible counter behind a doorway', () => {
    const doc = createSchematic({ width: 13, height: 6, length: 5 });
    const structure = shop().blocks;
    doc.blocks.push(...structure.filter((b) => !(b.x === 2 && b.z === 4 && b.y === 1)));
    for (const b of structure) if (b.x > 0) doc.blocks.push({ ...b, x: b.x + 6 });
    const labels = proposeFacade(doc);
    const approved = facadePart(doc, labels, 1, true)!;
    expect(approved.confirmed).toBe(true);
    expect(pointInPart([6, 2, 2], approved)).toBe(false);
    expect(pointInPart([2, 1, 2], approved)).toBe(false);
    expect(pointInPart([7, 2, 4], approved)).toBe(true);
    for (const b of doc.blocks.filter((b) => b.x === 6 && b.z > 0 && b.z < 4 && b.y < 5)) {
      expect(labels[facadeIndex(doc, b)]).toBe(0);
    }
  });
  it('separates the window surround, wall and roof from an interior made of the same wood', () => {
    const doc = shop(),
      labels = proposeFacade(doc);
    const at = (x: number, y: number, z: number) =>
      labels[facadeIndex(doc, { x, y, z, state: '' })];
    expect([at(1, 2, 4), at(3, 5, 2), at(1, 0, 0), at(2, 2, 4), at(3, 2, 4), at(2, 1, 2)]).toEqual([
      1, 2, 3, 4, 5, 0,
    ]);
    const wall = facadePart(doc, labels, 1, false)!;
    expect(wall.confirmed).toBe(false);
    expect(pointInPart([2, 1, 2], wall)).toBe(false);
    expect(pointInPart([1, 2, 4], wall)).toBe(true);
    const reversed = { ...doc, blocks: doc.blocks.slice().reverse() };
    expect(proposeFacade(reversed)).toEqual(labels);
    expect(canLabel({ ...doc.blocks[0]!, entity: new Uint8Array([1]) })).toBe(false);
  });
  it('picks the frontmost local cell on each projection without projecting a selection through the building', () => {
    const doc = shop();
    for (const face of ['+Z', '-Z', '+X', '-X', '+Y'] as const) {
      const projection = facadeProjection(doc, face);
      const b = doc.blocks[projection.offsets[0]!]!;
      const corners = {
        '+Z': [0, 5, 4],
        '-Z': [6, 5, 0],
        '+X': [6, 5, 4],
        '-X': [0, 5, 0],
        '+Y': [0, 5, 0],
      };
      expect([b.x, b.y, b.z]).toEqual(corners[face]);
    }
  });
  it('stores manual exclusions, rejects races, leaves the original intact and does not transfer labels to a new version', async () => {
    const doc = shop(),
      backend = new MemoryLibraryBackend(),
      store = new AssetLibraryStore(backend);
    const bytes = await encodeSchematic(doc, doc.blocks);
    const { version: v, entry } = await store.addAsset({ name: 'shop.schem', bytes });
    const labels = proposeFacade(doc);
    const kept = { x: 1, y: 2, z: 4, state: 'minecraft:oak_planks' };
    labels[facadeIndex(doc, kept)] = 0;
    const initial = entry.revision ?? 0;
    await expect(store.confirmFacade(v, v.digest, initial, '0')).rejects.toThrow();
    await expect(
      store.confirmFacade(v, v.digest, initial, labels.join(''), { face: '+X', local: [7, 0, 0] }),
    ).rejects.toThrow('入口');
    const entrance = { face: '+Z' as const, local: [1, 2, 4] as [number, number, number] };
    await store.confirmFacade(v, v.digest, initial, labels.join(''), entrance);
    const restored = (await store.getVersion(v)).version.entrance!;
    expect(restored).toEqual(entrance);
    const origin: [number, number, number] = [-3, 60, 7];
    const positions = ([0, 90, 180, 270] as const).map((rotation) =>
      transformLocalToWorld(restored.local, v.size!, { rotation, mirror: 'none', origin }),
    );
    expect(positions).toEqual([
      [-2, 62, 11],
      [-3, 62, 8],
      [2, 62, 7],
      [1, 62, 12],
    ]);
    await expect(store.confirmFacade(v, v.digest, initial, labels.join(''))).rejects.toThrow();
    const fresh = new AssetLibraryStore(backend);
    const confirmed = (await fresh.getVersion(v)).version.facade!;
    expect(confirmed).toEqual(labels.join(''));
    const copy = styledBlocks(doc, confirmed, 1, 'minecraft:bricks');
    expect(copy.changed).toBeGreaterThan(0);
    const roundtrip = await decodeSchematic(await encodeSchematic(doc, copy.blocks));
    expect(roundtrip.blocks).toContainEqual(kept);
    expect(roundtrip.blocks).toContainEqual(doc.blocks.at(-1));
    expect(
      (await fresh.createVersion(entry.assetId, { name: 'shop.schem', bytes })).version.facade,
    ).toBeUndefined();
    expect((await fresh.getVersion(v)).version.facade).toEqual(confirmed);
    expect(await store.getOriginalBytes(v)).toEqual(bytes);
  });
  it('does not change stairs, unknown blocks, block entities or unsupported target states', () => {
    const doc = shop();
    doc.blocks[0]!.state = 'minecraft:oak_stairs[facing=west]';
    doc.blocks[1]!.state = 'mod:glass';
    doc.blocks[2]!.entity = new Uint8Array([1]);
    const all = '1'.repeat(210);
    const result = styledBlocks(doc, all, 1, 'minecraft:stone');
    expect(result.blocks.slice(0, 3)).toEqual(doc.blocks.slice(0, 3));
    expect(result.skipped).toBeGreaterThanOrEqual(3);
    expect(() => styledBlocks(doc, all, 1, 'minecraft:air')).toThrow();
  });
});

// Local-only coverage and round-trip checks, not a semantic accuracy score.
const root = process.env.OWF_PART_QA_DIR;
it.skipIf(!root)(
  'checks facade candidates and preserves all non-target cells on the local corpus',
  async () => {
    const bytes = await readFile(join(root!, 'dataset.jsonl'));
    const store = new AssetLibraryStore(new MemoryLibraryBackend());
    const { added } = await store.addBatch([{ name: 'dataset.jsonl', bytes }]);
    let withWall = 0,
      changed = 0,
      copied = 0,
      kept = 0;
    for (const { version } of added) {
      const doc = await decodeSchematic(await store.getOriginalBytes(version));
      const labels = proposeFacade(doc);
      const proposed = facadePart(doc, labels, 1, false);
      if (!proposed) continue;
      withWall++;
      expect(proposed.confirmed).toBe(false);
      const copy = styledBlocks(doc, labels.join(''), 1, 'minecraft:stone_bricks');
      if (!copy.changed) continue;
      const after = await decodeSchematic(await encodeSchematic(doc, copy.blocks));
      expect(after.blocks.length).toBe(doc.blocks.length);
      expect(
        after.blocks.every((b, i) => {
          const original = doc.blocks[i]!;
          return (
            facadeIndex(doc, b) === facadeIndex(doc, original) &&
            b.state === copy.blocks[i]!.state &&
            (b.state === original.state || (labels[facadeIndex(doc, b)] === 1 && !original.entity))
          );
        }),
      ).toBe(true);
      changed += copy.changed;
      kept += doc.blocks.length - copy.changed;
      copied++;
    }
    console.info({ admitted: added.length, withWall, copied, changed, kept });
    expect(copied).toBeGreaterThan(0);
  },
  120000,
);
