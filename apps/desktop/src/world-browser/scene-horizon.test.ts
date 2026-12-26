import { expect, it } from 'vitest';
import { AIR, SurfaceAtlas } from '../../../../packages/client/src/world-browser/surface-atlas';
import { horizonSheets, horizonTiles } from './scene-horizon';

function paint(atlas: SurfaceAtlas, x: number, z: number, height: number) {
  atlas.add(Math.floor(x / 32), Math.floor(z / 32), {
    index: (x & 31) + 32 * (z & 31),
    height,
    rgb: new Uint32Array(16).fill(0x349abc),
    evidence: 0,
  });
}

it('跨负区块边界只绘制已知远景顶面，换窗时近景替换远景', () => {
  const atlas = new SurfaceAtlas();
  paint(atlas, 0, 0, 50);
  paint(atlas, -3, -2, -6);
  paint(atlas, -3, 0, AIR);
  paint(atlas, -18, 0, 100);
  paint(atlas, 2000, 2000, 1);
  const sheets = horizonSheets(atlas, [-1, -1]);
  expect(sheets.length).toBe(3);
  expect(horizonTiles(sheets, [-1, -1])).toEqual([{ x: -48, y: -6, z: -32, rgb: 0x349abc }]);
  expect(horizonTiles(sheets, [-17, -1])).toEqual(
    expect.arrayContaining([
      { x: 0, y: 50, z: 0, rgb: 0x349abc },
      { x: -288, y: 100, z: 0, rgb: 0x349abc },
    ]),
  );
  expect(horizonTiles(sheets, [-17, -1])).toHaveLength(2);
});

it('连续大图也只访问四个区域、最多 1080 个远景区块', () => {
  const atlas = new SurfaceAtlas();
  for (let z = -20; z <= 20; z++) for (let x = -20; x <= 20; x++) paint(atlas, x, z, 60);
  const sheets = horizonSheets(atlas, [0, 0]);
  expect(sheets).toHaveLength(4);
  expect(horizonTiles(sheets, [0, 0])).toHaveLength(1080);
});
