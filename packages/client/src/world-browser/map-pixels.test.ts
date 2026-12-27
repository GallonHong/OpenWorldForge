import { expect, it } from 'vitest';
import { WorldMetrics } from './world-metrics';
import { mapColor, mapPixels } from './map-pixels';
import { refine } from './world-profile';

it('航拍图的车道线、路面、水道、树冠使用不同色；实际顶面纹理跨列保持方向', () => {
  const ids = ['white_concrete', 'gray_concrete', 'water', 'oak_leaves'].map((id) =>
    mapColor('minecraft:' + id, () => 0),
  );
  expect(new Set(ids).size).toBe(4);
  const oak = Uint32Array.from({ length: 64 }, (_, i) => (0x80 + i) << 16);
  const metal = new Uint32Array(64).fill(0x3388ee);
  const tile = refine(
    {
      chunkX: -1,
      chunkZ: 0,
      status: 'loaded',
      blocks: Array(256).fill('oak'),
      top: Array(256).fill(1),
      profilePalette: ['air', 'oak'],
      bands: Int32Array.from(Array.from({ length: 256 }, (_, i) => [i, 1, 1, 1]).flat()),
    },
    () => 0x808080,
    undefined,
    [2, 2],
    new Map([[0, [[2, 'metal']]]]),
    (id) => (id === 'metal' ? metal : oak),
  );
  const rgba = mapPixels(tile, tile.rgb, 8);
  expect([...rgba.slice(0, 4)]).toEqual([0x33, 0x88, 0xee, 255]);
  expect(rgba[4 * 8]).toBe(128);
  expect(rgba[4 * 15]).toBe(135);
  expect(rgba[4 * (128 * 7 + 15)]).toBe(191);
  expect(mapPixels(tile, tile.rgb, 1)).toHaveLength(1024);
});
it('真实窗口计时区分索引、首图、三维源与后续成功跳转，滚动 P95 有界', () => {
  let now = 100;
  const timeline = new WorldMetrics(() => now);
  now = 120;
  timeline.opened();
  now = 136;
  timeline.ready(126, false);
  now = 145;
  expect(timeline.painted(140)).toBe(true);
  now = 300;
  timeline.ready(160, true);
  for (let i = 1; i <= 40; i++) {
    now += 50;
    timeline.ready(now - i, false);
  }
  expect(timeline.snapshot()).toMatchObject({
    openMs: 20,
    firstWindowMs: 36,
    firstMapMs: 45,
    paintP95: 5,
    firstMeshMs: 140,
    jumpCount: 41,
    lastWindowMs: 40,
    jumpP95: 39,
  });
});
