import { expect, it } from 'vitest';
import {
  isWorldPlan,
  isPlanNature,
  isNaturePreview,
  cityExample,
  projectedRegions,
  riverValleyExample,
  parseWorldPlanPreview,
  type PlanColumn,
  type PlanPreview,
} from '@owf/client';
import {
  bindForest,
  defaults,
  extendLake,
  insertMidpoint,
  moveMountain,
  movePath,
  nearestTree,
  riskAt,
  slot,
  suggestPath,
  westBank,
} from './model';
import { record, travel, type DraftHistory } from '../plan-edit';

const columns = (fn: (x: number, z: number) => PlanColumn): PlanPreview => ({
  columns: Array.from({ length: 128 * 128 }, (_, i) =>
    fn((i % 128) - 64, Math.floor(i / 128) - 64),
  ),
});

it('rejects malformed ecology, duplicate pins, unsafe path shapes and invalid reports', () => {
  const clean = defaults();
  expect(isPlanNature(clean)).toBe(true);
  for (const extra of [
    { reeds: 101 },
    {
      keep: [
        [1, 2, 3],
        [1, 99, 3],
      ],
    },
    { locks: [0, 0] },
    { locks: [-1] },
    { bindings: [{ forest: 1, mountain: 1, origin: [0, 0] }] },
    { sweep: null },
    { write: true },
  ])
    expect(isPlanNature({ ...clean, ...extra })).toBe(false);
  const report = {
    reeds: [0],
    pinned: [31],
    footprint: [16383],
    risks: [200],
    cut: 6,
    filled: 0,
    conflicts: [],
    bottom: 55,
  };
  expect(isNaturePreview(report)).toBe(true);
  const p = columns(() => [65, null, false, false, false]);
  for (const bad of [
    { reeds: [1, 1] },
    { pinned: [16384] },
    { filled: 1 },
    { bottom: null },
    { cut: 65537 },
    { footprint: [-1] },
  ]) {
    expect(() => parseWorldPlanPreview({ ...p, nature: { ...report, ...bad } })).toThrow();
  }
});

it('mountain translation leaves fixed forest in place and detaching bakes in the displayed location', () => {
  const doc = westBank(riverValleyExample())!;
  const binding = doc.nature!.bindings[0]!;
  const translated = moveMountain(doc, binding.mountain, -32)!;
  expect(isWorldPlan(JSON.parse(JSON.stringify(translated)))).toBe(true);
  const displayed = projectedRegions(translated);
  for (const f of doc.regions.filter((r) => r.kind === 'forest')) {
    const projected = displayed.find((r) => r.id === f.id)!;
    expect(projected.outer).toEqual(
      f.id === binding.forest ? f.outer.map(([x, z]) => [x - 32, z]) : f.outer,
    );
  }
  expect(bindForest(translated, binding.forest).regions).toEqual(displayed);
  expect(moveMountain(translated, binding.mountain, -32)).toBeUndefined();
  expect(moveMountain(translated, binding.mountain, 32)).toEqual(doc);
});

it('keeps the active city proposal, existing street masks and land reservations distinct from the sample', () => {
  const doc = cityExample(true, 'manual');
  const sample = westBank(doc)!;
  expect(isWorldPlan(sample)).toBe(true);
  expect(sample.city).toBe(doc.city);
  expect(sample.regions.slice(0, doc.regions.length)).toEqual(doc.regions);
  expect(new Set(sample.regions.map((r) => r.id)).size).toBe(sample.regions.length);
  expect(
    westBank({ ...sample, regions: [...sample.regions, ...riverValleyExample().regions] }),
  ).toBeUndefined();
});

it('stretches lake rings from the north without shifting the south and reopens both changes', () => {
  const doc = westBank(cityExample(true))!;
  const binding = doc.nature!.bindings[0]!;
  const moved = moveMountain(doc, binding.mountain, -32)!;
  const lake = moved.regions.find((r) => r.kind === 'lake')!;
  const withIsland = {
    ...lake,
    holes: [
      [
        [-48, 12],
        [-42, 12],
        [-42, 16],
        [-48, 16],
      ] as typeof lake.outer,
    ],
  };
  const enlarged = extendLake(withIsland)!;
  expect(enlarged.outer).toEqual([
    [-55, 0],
    [-32, 0],
    [-32, 26],
    [-55, 26],
  ]);
  expect(enlarged.holes).toEqual([
    [
      [-48, 6],
      [-42, 6],
      [-42, 12],
      [-48, 12],
    ],
  ]);
  expect(lake.outer[0]).toEqual([-55, 8]);
  expect(extendLake({ ...withIsland, enabled: false })).toBeUndefined();
  expect(
    extendLake({
      ...withIsland,
      outer: [
        [-55, -57],
        [-32, 5],
        [-55, 5],
      ],
    }),
  ).toBeUndefined();
  const next = { ...moved, regions: moved.regions.map((r) => (r === lake ? enlarged : r)) };
  const original: DraftHistory = { past: [], now: { doc }, future: [] };
  const changed = record(record(original, { doc: moved }), { doc: next });
  const undo = travel(changed, false);
  expect(undo.now.doc).toEqual(moved);
  expect(travel(undo, false).now.doc).toEqual(doc);
  const saved = JSON.parse(JSON.stringify(travel(undo, true).now.doc));
  expect(isWorldPlan(saved)).toBe(true);
  expect(saved).toEqual(next);
});

it('reports only marked risks, uses actual neighbour heights and never wraps map edges', () => {
  const p = columns(() => [70, null, false, false, false]);
  const i = slot([63, 5]);
  p.columns[i] = [66, 69, false, false, true];
  p.columns[i + 1] = [15, null, false, false, false];
  p.columns[i - 128] = [68, null, false, false, false];
  expect(riskAt(p, i)).toContain('X 63 Z 4 地面 Y 68');
  expect(riskAt(p, i)).not.toContain('15');
  expect(riskAt(p, i - 128)).toBeUndefined();
  p.columns[i] = [66, null, false, false, true];
  expect(riskAt(p, i)).toContain('统一水面');
});

it('suggests an open mouth from measured heights, supports path movement, full undo, and one known dry platform', () => {
  const p = columns((x) => [x < 0 ? 64 : 76, null, false, false, false]);
  const path = suggestPath(p, 'cut', [0, 0])!;
  expect(path.points[0]![0]).toBeLessThan(0);
  expect(path.points[1]![0]).toBeGreaterThan(0);
  expect(path.points[0]![1]).toBe(66);
  expect(movePath(path, 0, 1000)).toBeUndefined();
  expect(insertMidpoint(path.points)).toHaveLength(3);
  expect(
    insertMidpoint([
      [1, 2, 3],
      [2, 2, 3],
    ]),
  ).toBeUndefined();
  const doc = { ...riverValleyExample(), nature: { ...defaults(), sweep: path } };
  const moved = { ...doc, nature: { ...doc.nature, sweep: movePath(path, 2, 1)! } };
  expect(isWorldPlan(moved)).toBe(true);
  const state: DraftHistory = { past: [], now: { doc }, future: [] };
  const undo = travel(record(state, { doc: moved }), false);
  expect(undo.now.doc).toEqual(doc);
  expect(travel(undo, true).now.doc).toEqual(moved);
  expect(suggestPath(p, 'fill', [30, 2])?.points[0]?.[1]).toBe(77);
  const wet = columns(() => [62, 64, false, false, false]);
  expect(suggestPath(wet, 'cut')).toBeUndefined();
  p.columns[slot([11, 14])]![2] = true;
  expect(nearestTree(p, [], [10, 15])).toEqual([11, 76, 14]);
  expect(nearestTree(p, [[11, 76, 14]], [10, 15])).toBeUndefined();
});
