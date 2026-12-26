import { expect, test } from 'vitest';
import { suggestHeight } from './estimate';
import type { BrowserView } from './desktop';
import type { ExtractionSelection } from './extraction';
test('explicit height suggestion uses real columns, preserves cutouts, does not truncate unknown data', () => {
  const view: BrowserView = {
    center: [-7, -7],
    meshY: 35,
    tiles: [
      {
        chunkX: -1,
        chunkZ: -1,
        status: 'loaded',
        top: Array(256).fill(62),
        blocks: Array(256).fill('minecraft:stone'),
      },
    ],
  };
  for (let x = 4; x <= 11; x++) for (let z = 4; z <= 11; z++) view.tiles[0]!.top[x + 16 * z] = 85;
  const original: ExtractionSelection = {
    bounds: [
      [-12, 45, -12],
      [-5, 90, -5],
    ],
    subtract: [
      [
        [-10, 51, -10],
        [-9, 57, -9],
      ],
    ],
  };
  const proposal = suggestHeight(view, original);
  expect(proposal.bounds).toEqual([
    [-12, 51, -12],
    [-5, 86, -5],
  ]);
  expect(proposal.subtract).toEqual(original.subtract);
  expect(original.bounds[0][1]).toBe(45);
  expect(() =>
    suggestHeight(view, {
      bounds: [
        [-12, 1, -12],
        [3, 3, 3],
      ],
      subtract: [],
    }),
  ).toThrow('未读');
  view.tiles[0]!.top[4 + 16 * 4] = 1700;
  expect(() => suggestHeight(view, original)).toThrow('65,536');
});
