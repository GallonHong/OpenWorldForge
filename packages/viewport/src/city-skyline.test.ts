import { expect, test } from 'vitest';
import { skyline, extentRadius } from './city-skyline';
import {
  SurfaceAtlas,
  summarize,
  measuredRoofs,
  UNKNOWN_ROOF,
  AIR,
} from '../../client/src/world-browser/surface-atlas';
import type { WorldLayers } from '../../client/src/world-browser/world-layers';

function offer(a: SurfaceAtlas, x: number, z: number, h: number) {
  a.add(
    x >> 5,
    z >> 5,
    summarize(
      {
        chunkX: x,
        chunkZ: z,
        blocks: Array(256).fill('minecraft:stone_bricks'),
        status: 'loaded',
        top: Array(256).fill(h),
      },
      () => 0xafab8c,
    ),
  );
}
function run(a: SurfaceAtlas, budget = 14000, reach = 512) {
  const work = skyline(a, { center: [8, 8], radius: 4, budget, reach });
  for (;;) {
    const row = work.next();
    if (row.done) return row.value;
  }
}
test('8 × 8 measurements preserve a real roof but not an isolated spike or an unsampled surface', () => {
  const top = new Int32Array(256).fill(63);
  top[0] = 90;
  for (let z = 0; z < 5; z++) for (let x = 8; x < 12; x++) top[z * 16 + x] = 74;
  for (let z = 8; z < 16; z++) for (let x = 0; x < 3; x++) top[z * 16 + x] = AIR;
  expect([...measuredRoofs(top)]).toEqual([63, 74, UNKNOWN_ROOF, 63]);
});
test('far terrain crosses negative region seams, shows high sides and leaves unobserved holes empty', () => {
  const a = new SurfaceAtlas();
  for (const x of [-33, -32, -31, -29, 0, 2]) offer(a, x, -1, x === -32 ? 96 : 62);
  const result = run(a, 20000, 1080);
  expect(extentRadius(a, [8, 8])).toBeGreaterThan(512);
  expect(result.crossed).toBe(16);
  expect(result.highest).toBe(96);
  expect(result.sideFaces).toBeGreaterThan(0);
  const faces = result.tile.faces!;
  for (let i = 0; i < faces.length; i += 7) {
    const x = faces[i]!,
      width = faces[i + 5]!;
    if (faces[i + 3] === 3) {
      expect(x).toBeLessThan(0);
      expect(x + width <= -30 * 16 || x >= -29 * 16).toBe(true);
    }
  }
});
test('changes win over disk checkpoints, eviction never reintroduces a stale roof', () => {
  const atlas = new SurfaceAtlas();
  offer(atlas, 20, 10, 72);
  const tile = { top: new Int32Array(256).fill(98) };
  let visible = true;
  atlas.layers = {
    *edits() {
      yield [20, 10];
    },
    tile() {
      return visible ? tile : undefined;
    },
  } as unknown as WorldLayers;
  expect(run(atlas).highest).toBe(98);
  visible = false;
  expect(run(atlas).crossed).toBe(0);
  atlas.layers = undefined;
  expect(run(atlas).highest).toBe(72);
});
test('coarsening retains a landmark while respecting the draw and storage limits', () => {
  const atlas = new SurfaceAtlas();
  for (let j = -32; j < 32; j++)
    for (let i = -32; i < 32; i++) offer(atlas, i, j, i === 27 && j === 13 ? 125 : 66);
  const model = run(atlas, 3500, 1200);
  expect(model.stride).toBeGreaterThan(8);
  expect(model.highest).toBe(125);
  expect(model.crossed).toBe((64 * 64 - 81) * 4);
  expect(model.tile.faces!.length / 7).toBeLessThanOrEqual(3500);
  expect(atlas.roofBytes).toBe(32768);
  const reduced = run(atlas, 8, 1200);
  expect(reduced.tile.faces!.length / 7).toBeLessThanOrEqual(8);
  expect(reduced.exhausted).toBe(true);
});
