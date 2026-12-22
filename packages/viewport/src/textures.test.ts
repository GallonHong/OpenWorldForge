import { it, expect } from 'vitest';
import type { PackSource, FaceIndex } from '@owf/client';
import { directFace, faceUV } from './textures';

const pack: PackSource = {
  key: 'one',
  name: 'test',
  edition: 'java',
  read: async () => undefined,
  paths: new Set(
    [
      'grass_block_top',
      'grass_block_side',
      'dirt',
      'oak_log',
      'oak_log_top',
      'furnace_front',
      'furnace_side',
    ].map((n) => 'assets/minecraft/textures/block/' + n + '.png'),
  ),
};
it('distinguishes top, bottom, side, axis, facing and missing materials', () => {
  const resolve = (name: string, face: FaceIndex, properties: Record<string, string> = {}) =>
    directFace(pack, { id: 'minecraft:' + name, properties }, face);
  expect(resolve('grass_block', 3)).toMatchObject({
    tint: 'grass',
    path: 'assets/minecraft/textures/block/grass_block_top.png',
  });
  expect(resolve('grass_block', 2)?.path).toMatch(/dirt.png$/);
  expect(resolve('grass_block', 5)?.path).toMatch(/grass_block_side.png$/);
  expect(resolve('oak_log', 1, { axis: 'x' })?.path).toMatch(/oak_log_top.png$/);
  expect(resolve('oak_log', 2, { axis: 'x' })?.turns).toBe(1);
  expect(resolve('oak_log', 0, { pillar_axis: 'z' })?.turns).toBe(1);
  expect(resolve('furnace', 4, { facing: 'north' })?.path).toMatch(/furnace_front.png$/);
  expect(resolve('unknown', 0)).toBeUndefined();
});
it('every face repeats once per unit rather than once per merged quad', () => {
  for (let face = 0; face < 6; face++) {
    const [s, t] = faceUV(face, 7, 12, 0);
    expect([Math.abs(s), Math.abs(t)].sort((a, b) => a - b)).toEqual([7, 12]);
    expect(faceUV(face, 7, 12, 1)).toEqual([t, -s]);
  }
});
