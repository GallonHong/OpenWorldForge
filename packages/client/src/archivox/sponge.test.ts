import { expect, it } from 'vitest';
import { createSchematic, decodeSchematic, encodeSchematic } from './index';
import { blockIndex, stateParts } from './exchange-common';

it('round trips a non-cubic Sponge document using the Archivox codec', async () => {
  const doc = {
    ...createSchematic({ width: 3, height: 2, length: 4 }),
    offset: [-16, 7, 3] as const,
  };
  const blocks = [
    { x: 2, y: 1, z: 3, state: 'minecraft:oak_stairs[facing=north,half=bottom,shape=straight]' },
  ];
  const result = await decodeSchematic(await encodeSchematic(doc, blocks));
  expect(result.blocks).toEqual(blocks);
  expect(result.offset).toEqual(doc.offset);
  expect(result.sourceSpongeVersion).toBe(3);
  expect(blockIndex([2, 1, 3], result.size)).toBe(23);
  expect(stateParts(result.blocks[0]!.state).properties.facing).toBe('north');
});
it('rejects malformed inputs, duplicate positions and excessive dimensions', async () => {
  await expect(decodeSchematic(new Uint8Array([0x1f, 0x8b, 1, 2]))).rejects.toThrow();
  const block = { x: 0, y: 0, z: 0, state: 'minecraft:stone' };
  await expect(
    encodeSchematic(createSchematic({ width: 1, height: 1, length: 1 }), [block, block]),
  ).rejects.toThrow();
  expect(() => createSchematic({ width: 101, height: 100, length: 100 })).toThrow();
});
