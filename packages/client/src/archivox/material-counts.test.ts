import { expect, test } from 'vitest';
import { countMaterials, materialsCsv } from './material-counts';
import type { VoxelPreview } from '../voxels';

function material(
  id: string,
  count: number,
  properties: VoxelPreview['palette'][number]['properties'] = {},
) {
  return { id: 'minecraft:' + id, count, properties };
}

test('uses aggregated states and counts only one half of paired ingredients', () => {
  const palette = [
    material('air', 500),
    material('stone', 0),
    material('oak_slab', 3, { type: 'double' }),
    material('oak_slab', 1, { type: 'top' }),
    material('oak_door', 2, { half: 'upper' }),
    material('oak_door', 2, { half: 'lower' }),
    material('white_bed', 1, { part: 'head' }),
    material('white_bed', 1, { part: 'foot' }),
    material('snow', 2, { layers: '6' }),
    material('candle', 3, { candles: 4 }),
    material('sea_pickle', 1, { pickles: 2 }),
    material('peony', 1, { half: 'upper' }),
  ];
  const rows = countMaterials({ palette, source: 'schem' });
  expect(rows.map((r) => [r.id.slice(10), r.cells, r.items])).toEqual([
    ['oak_door', 4, 2],
    ['oak_slab', 4, 7],
    ['candle', 3, 12],
    ['snow', 2, 12],
    ['white_bed', 2, 1],
    ['peony', 1, 0],
    ['sea_pickle', 1, 2],
  ]);
  expect(rows[1]?.index).toBe(2);
});

test('keeps unverified quantities unknown, without losing cell counts', () => {
  const palette = [
    material('snow', 1, { layers: 9 }),
    material('snow', 2, { layers: 1 }),
    material('lava', 2),
    { id: 'mod:door', properties: {}, count: 1 },
  ];
  expect(countMaterials({ palette, source: 'nbt' }).map((r) => r.items)).toEqual([
    null,
    null,
    null,
  ]);
  expect(countMaterials({ palette: [material('stone', 20)], source: 'bedrock' })).toEqual([
    { id: 'minecraft:stone', cells: 20, items: null, index: 0 },
  ]);
  expect(countMaterials({ palette: [], source: 'demo' })).toEqual([]);
});
test('escapes spreadsheet formulas and distinguishes unknown from zero in CSV', () => {
  expect(
    materialsCsv([
      { id: ' =SUM("1",2)', index: 0, cells: 7, items: null },
      { id: 'minecraft:peony', index: 1, cells: 1, items: 0 },
    ]),
  ).toBe(`"方块 ID","格数","预估用量"\r\n"' =SUM(""1"",2)","7",""\r\n"minecraft:peony","1","0"`);
});
