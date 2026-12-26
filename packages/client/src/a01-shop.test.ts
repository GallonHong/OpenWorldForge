import { expect, it } from 'vitest';
import { createSchematic, decodeSchematic, encodeSchematic } from './archivox';
import { assetInput } from './assets';
import { applySchematicDelta, type Delta } from './blueprints';

const size = { width: 9, height: 10, length: 9 };
const offset = [-17, 5, -1] as const;
const dataVersion = 3465;
const shopBlocks = [
  { x: 2, y: 1, z: 3, state: 'minecraft:oak_planks' },
  { x: 2, y: 6, z: 0, state: 'minecraft:stone_bricks' },
  { x: 3, y: 6, z: 0, state: 'minecraft:glass' },
];
const wallPosition = '2,6,0';
const wallEdit: Delta = {
  palette: [{ id: 'minecraft:cobblestone' }],
  writes: [[-15, 11, -1, 0]],
};

function shopSchematic() {
  return encodeSchematic({ ...createSchematic(size, dataVersion), offset }, shopBlocks);
}

function statesByPosition(blocks: typeof shopBlocks) {
  return new Map(blocks.map(({ x, y, z, state }) => [`${x},${y},${z}`, state]));
}

it('round-trips the A01 shop as Sponge v3 with its signed origin and clear bridgehead', async () => {
  const decoded = await decodeSchematic(await shopSchematic());

  expect(decoded.size).toEqual(size);
  expect(decoded.offset).toEqual(offset);
  expect(decoded.dataVersion).toBe(dataVersion);
  expect(decoded.sourceSpongeVersion).toBe(3);
  const blocks = statesByPosition(decoded.blocks);
  expect(decoded.blocks).toHaveLength(3);
  expect(blocks).toEqual(statesByPosition(shopBlocks));
  for (const position of ['8,6,4', '8,6,5', '8,7,4', '8,7,5']) {
    expect(blocks.has(position), `bridgehead at ${position}`).toBe(false);
  }
});

it('changes only the wall at world [-15,11,-1] and preserves the source bytes', async () => {
  const original = await shopSchematic();
  const snapshot = original.slice();
  const before = await decodeSchematic(original);
  const edited = await decodeSchematic(await applySchematicDelta(original, wallEdit));

  const expected = statesByPosition(before.blocks);
  expect(expected.get(wallPosition)).toBe('minecraft:stone_bricks');
  expected.set(wallPosition, 'minecraft:cobblestone');
  expect(edited.blocks).toHaveLength(before.blocks.length);
  expect(statesByPosition(edited.blocks)).toEqual(expected);
  expect(edited.size).toEqual(before.size);
  expect(edited.offset).toEqual(before.offset);
  expect(edited.dataVersion).toBe(before.dataVersion);
  expect(original).toEqual(snapshot);
});

it('keeps same-named original and edited shop files distinguishable at asset input', async () => {
  const original = await shopSchematic();
  const edited = await applySchematicDelta(original, wallEdit);
  const originalFile = new File([new Uint8Array(original)], '商铺.schem');
  const editedFile = new File([new Uint8Array(edited)], '商铺.schem');
  const originalAsset = await assetInput(originalFile);
  const editedAsset = await assetInput(editedFile);

  const metadata = { name: '商铺.schem', format: 'schem', platform: 'java' };
  expect(originalAsset).toMatchObject(metadata);
  expect(editedAsset).toMatchObject(metadata);
  expect(editedAsset.bytes).not.toEqual(originalAsset.bytes);

  const reopenedOriginal = await decodeSchematic(new Uint8Array(await originalFile.arrayBuffer()));
  const reopenedEdited = await decodeSchematic(new Uint8Array(await editedFile.arrayBuffer()));
  expect(statesByPosition(reopenedOriginal.blocks).get(wallPosition)).toBe(
    'minecraft:stone_bricks',
  );
  expect(statesByPosition(reopenedEdited.blocks).get(wallPosition)).toBe('minecraft:cobblestone');
});

it('rejects duplicate and out-of-bounds world writes without changing the source', async () => {
  const original = await shopSchematic();
  const snapshot = original.slice();

  await expect(
    applySchematicDelta(original, { ...wallEdit, writes: [...wallEdit.writes, [-15, 11, -1, 0]] }),
  ).rejects.toThrow(/重复的蓝图变化/);
  expect(original).toEqual(snapshot);

  await expect(
    applySchematicDelta(original, { ...wallEdit, writes: [...wallEdit.writes, [-18, 11, -1, 0]] }),
  ).rejects.toThrow(/\(-1, 6, 0\) 超出建筑范围/);
  expect(original).toEqual(snapshot);
});
