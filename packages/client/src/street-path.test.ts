import { expect, it } from 'vitest';
import { streetAnchors, bridgeAnchors } from './street-path';
import { validDistrict, type DistrictReport } from './district';
import { validGroups } from './groups';
it('keeps signed deck endpoints aligned and rejects an empty drag', () => {
  expect(bridgeAnchors([-12, 4], [15, 3])).toEqual([
    [-12, 4],
    [15, 4],
  ]);
  expect(bridgeAnchors([6, 19], [4, -9])).toEqual([
    [6, 19],
    [6, -9],
  ]);
  expect(bridgeAnchors([-1, 4], [-1, 4])).toEqual([]);
});

it('keeps street bends and reduces dense collinear pointer events', () => {
  const samples = Array.from({ length: 81 }, (_, i): [number, number] => [-20 + i / 2, 0]);
  expect(streetAnchors([...samples, [20, 4], [20, 12]])).toEqual([
    [-20, 0],
    [20, 0],
    [20, 12],
  ]);
  expect(streetAnchors([[0, 0]])).toEqual([]);
  expect(streetAnchors(Array.from({ length: 50 }, (_, i) => [i, (i % 2) * 8]))).toHaveLength(17);
});
it('validates authenticated street report and ordinary group boundaries separately', () => {
  const report: DistrictReport = {
    project: 0,
    dependencies: 1,
    preset: 'modern',
    trigger: 'manual_ui',
    order: 'forward',
    riverbend: false,
    bounds: [
      [0, 2, 0],
      [1, 2, 0],
    ],
    duplicates: 0,
    pages: [{ page: [0, 0, 0], changed: 1, duplicates: 0 }],
    writes: [{ at: [0, 2, 0], owner: 'world:street', part: 'street', block: 'minecraft:stone' }],
    street: {
      id: 1,
      style: 'hillside',
      width: 3,
      path: [
        [0, 2, 0],
        [1, 2, 0],
      ],
      anchors: [
        [0, 0],
        [1, 0],
      ],
      connectors: 0,
      clearedTrees: 0,
      shops: [{ group: 257, kind: 'tavern', door: [1, 2, 1], locked: false, toward: [0, -1] }],
    },
  };
  expect(validDistrict(report)).toBe(true);
  expect(
    validGroups(
      [
        { id: 1, cells: [[1, 2, 3]] },
        { id: 257, cells: [[5, 6, 7]] },
      ],
      257,
    ),
  ).toBe(true);
  expect(validGroups([{ id: 1281, cells: [[5, 6, 7]] }])).toBe(false);
  report.street!.shops[0]!.group = 2;
  expect(validDistrict(report)).toBe(false);
});
