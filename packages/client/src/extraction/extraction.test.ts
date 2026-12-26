import { expect, it } from 'vitest';
import { BlobReader, ZipReader } from '@zip.js/zip.js/lib/zip-core-native.js';
import { decodeSchematic } from '../archivox';
import {
  anchorShift,
  archive,
  crop,
  encodePart,
  exampleShops,
  pos,
  review,
  slot,
  sourceBlocks,
  type Snapshot,
  type Split,
  type Owner,
} from './index';
it('reassembles two corrected copies with one shared wall and a crossing eave', async () => {
  const src = exampleShops();
  const blocks = sourceBlocks(src);
  const p: Split = {
    owners: blocks.map((b) => (b.x === 0 ? 0 : b.x < 0 ? 1 : 2)),
    distances: [],
    edges: [],
    seeds: [
      [-4, 70, 2],
      [4, 70, 2],
    ],
  };
  const changed = review(blocks, p, [
    { min: [0, 70, 1], max: [0, 73, 3], owner: 3 },
    { min: [-1, 75, 2], max: [1, 75, 2], owner: 2 },
  ]);
  expect(changed.groups.map((g) => g.length)).toEqual([112, 92]);
  expect([changed.union, changed.shared, changed.undecided]).toEqual([192, 12, 0]);
  const rows = new Map<number, string>();
  for (const group of changed.groups) {
    const part = crop(src, group, false, true);
    const { bytes } = await encodePart(src, part);
    const doc = await decodeSchematic(bytes);
    for (const block of doc.blocks) {
      if (block.state === 'minecraft:structure_void') continue;
      const key = slot(
        [block.x + doc.offset[0], block.y + doc.offset[1], block.z + doc.offset[2]],
        src.size,
        src.min,
      );
      if (rows.has(key)) expect(rows.get(key)).toBe(block.state);
      rows.set(key, block.state);
    }
    const origin = group[0]!.at;
    const trans = anchorShift(part, origin);
    expect(trans.local.map((n, k) => n + trans.toWorld[k]!)).toEqual(origin);
  }
  expect(rows.size).toEqual(192);
  expect(blocks.every((b) => rows.get(b.index) === b.state)).toBe(true);
  expect(p.owners.filter((x) => x === 0)).toHaveLength(13);
});
it('keeps excluded background, explicit air, and the original source distinct', async () => {
  const src: Snapshot = {
    ...exampleShops(),
    min: [-17, 64, 511],
    size: [4, 1, 1],
    cells: [
      [0, 1],
      [1, 0],
      [3, 1],
    ],
    holes: [2],
  };
  const baseline = structuredClone(src);
  const blocks = sourceBlocks(src);
  const cut = crop(src, blocks, true, true);
  expect(cut.holes).toEqual([2]);
  expect(crop(src, blocks, false, true).holes.sort()).toEqual([1, 2]);
  const copy = await decodeSchematic((await encodePart(src, cut)).bytes);
  expect(copy.blocks.map((b) => [b.x, b.state])).toEqual([
    [0, 'minecraft:stone_bricks'],
    [2, 'minecraft:structure_void'],
    [3, 'minecraft:stone_bricks'],
  ]);
  expect(() => anchorShift(cut, [-15, 64, 511])).toThrow();
  expect(slot(pos(3, cut.size, cut.min), cut.size, cut.min)).toBe(3);
  expect(src).toEqual(baseline);
  expect(() => sourceBlocks({ ...src, cells: src.cells.slice(1) })).toThrow();
  expect(() => sourceBlocks({ ...src, holes: [0] })).toThrow();
  for (const owner of [0, 1, 2, 3, 4] as Owner[]) {
    const reviewCopy = review(blocks, undefined, [{ min: src.min, max: src.min, owner }]);
    expect(reviewCopy.owners[0]).toBe(owner);
  }
});
it('validates paths, cancellation and duplicate names before publication', async () => {
  const record = { path: 'a/capture.json', body: '{}' };
  await expect(archive([record, record])).rejects.toThrow();
  await expect(archive([{ path: '../escape', body: 'x' }])).rejects.toThrow();
  const controller = new AbortController();
  controller.abort();
  await expect(archive([record], controller.signal)).rejects.toThrow();
  const reader = new ZipReader(new BlobReader(await archive([record])));
  try {
    expect((await reader.getEntries()).map((e) => e.filename)).toEqual(['a/capture.json']);
  } finally {
    await reader.close();
  }
});
