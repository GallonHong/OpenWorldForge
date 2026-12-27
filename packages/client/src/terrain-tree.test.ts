import { it, expect } from 'vitest';
import { createSchematic, encodeSchematic } from './archivox';
import { AssetLibraryStore, MemoryLibraryBackend } from './library';
import { treeSnapshot } from './terrain-tree';
it('captures a chosen revision around its actual trunk, never an unrelated replacement', async () => {
  const lib = new AssetLibraryStore(new MemoryLibraryBackend());
  const material = 'minecraft:oak_log[axis=y]';
  const top = 'minecraft:oak_leaves[distance=1,persistent=true,waterlogged=false]';
  const bytes = await encodeSchematic(createSchematic({ width: 4, height: 5, length: 3 }, 3465), [
    { x: 2, y: 1, z: 1, state: material },
    { x: 2, y: 2, z: 1, state: top },
    { x: 1, y: 2, z: 1, state: top },
  ]);
  const { entry } = await lib.addAsset({ name: 'oak.schem', bytes });
  const later = await encodeSchematic(createSchematic({ width: 1, height: 1, length: 2 }, 3465), [
    { x: 0, y: 0, z: 0, state: 'minecraft:gold_block' },
    { x: 0, y: 0, z: 1, state: material },
  ]);
  await lib.createVersion(entry.assetId, { name: 'replacement.schem', bytes: later });
  const result = await treeSnapshot(lib, { assetId: entry.assetId, version: 1 });
  expect(result.blocks).toContainEqual([0, 0, 0, 0]);
  expect(result.blocks).toContainEqual([-1, 1, 0, 1]);
  await expect(treeSnapshot(lib, { assetId: entry.assetId, version: 2 })).rejects.toThrow('单根');
});
