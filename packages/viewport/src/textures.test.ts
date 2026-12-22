import { it, expect } from 'vitest';
import { createResolver, folderPack, type PackSource, type FaceIndex } from '@owf/client';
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

it('exports a public pack resolver and maps a horizontal log through a model and override', async () => {
  const file = (path: string, content: string) =>
    Object.defineProperty(new File([content], 'asset'), 'webkitRelativePath', {
      value: 'pack/assets/minecraft/' + path,
    });
  const base = folderPack([
    file(
      'blockstates/oak_log.json',
      JSON.stringify({
        variants: { 'axis=z': { model: 'minecraft:block/log_horizontal', x: 90 } },
      }),
    ),
    file(
      'models/block/log_horizontal.json',
      JSON.stringify({
        parent: 'minecraft:block/cube_column_horizontal',
        textures: { side: 'minecraft:block/bark', end: 'minecraft:block/end' },
      }),
    ),
    file('textures/block/bark.png', 'base'),
    file('textures/block/end.png', 'end'),
  ]);
  const top = folderPack([file('textures/block/bark.png', 'override')]);
  const packsHighToLow = [top, base] satisfies readonly PackSource[];
  const state = { id: 'minecraft:oak_log', properties: { axis: 'z' } };
  const resolver = createResolver(packsHighToLow);
  expect(await resolver.resolve(state, 0)).toMatchObject({
    path: 'assets/minecraft/textures/block/bark.png',
    turns: 1,
    pack: top.key,
  });
  expect(await resolver.resolve(state, 4)).toMatchObject({
    path: 'assets/minecraft/textures/block/end.png',
    pack: base.key,
  });
  expect((await createResolver([base, top]).resolve(state, 0))?.pack).toBe(base.key);
});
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
