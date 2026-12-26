import { expect, test } from 'vitest';
import type { BrowserView } from './desktop';
import type { XYZ } from '../voxels';
import { selectionSize, type ExtractionSelection, type ObservedWindow } from './extraction';
import { describeObservation, expandScope } from './preflight';

const view: BrowserView = { center: [-1, 0], tiles: [] };
const live = new AbortController().signal;
const scope: ExtractionSelection = {
  bounds: [
    [-12, 2, -7],
    [-1, 10, 7],
  ],
  subtract: [
    [
      [-2, 6, 0],
      [-1, 6, 0],
    ],
  ],
  mode: 'building',
  geometry: true,
};
const axes = [0, 1, 2] as const;

function sample(s: ExtractionSelection, end: XYZ, reverse = false) {
  const size = selectionSize(s),
    min = s.bounds[0];
  const palette = [{ id: 'minecraft:air' }, { id: 'minecraft:bricks' }, { id: 'minecraft:stone' }];
  if (reverse) palette.splice(1, 2, palette[2]!, palette[1]!);
  const data: ObservedWindow = {
    min,
    size,
    mode: s.mode,
    geometry: s.geometry,
    cells: [],
    holes: [],
    blocked: [],
    restricted: [],
    palette,
  };
  const members: number[] = [];
  let i = 0;
  for (let y = min[1]; y <= s.bounds[1][1]; y++)
    for (let z = min[2]; z <= s.bounds[1][2]; z++)
      for (let x = min[0]; x <= s.bounds[1][0]; x++, i++) {
        const p: XYZ = [x, y, z];
        if (s.subtract.some(([a, b]) => axes.every((k) => p[k] >= a[k] && p[k] <= b[k]))) {
          data.holes.push(i);
          continue;
        }
        const building = x >= -8 && z >= -3 && y >= 4 && axes.every((k) => p[k] <= end[k]);
        if (building) members.push(i);
        if (s.geometry && x === -7 && y === 6 && z === 0) data.restricted!.push([i, '仅供识别']);
        const id = building ? 'minecraft:bricks' : y <= 4 ? 'minecraft:stone' : 'minecraft:air';
        data.cells.push([i, palette.findIndex((p) => p.id === id)]);
      }
  return { data, members };
}

function setup(
  end: XYZ = [24, 8, 2],
  s = scope,
  change?: (data: ObservedWindow, n: number) => void,
) {
  const { data, members } = sample(s, end);
  const inspection = describeObservation(
    data,
    s,
    [{ name: '甲', cells: members, incomplete: true, parent: null, reasons: [] }],
    view,
  );
  const calls: ExtractionSelection[] = [];
  const reader = {
    async observe(v: BrowserView, selection: ExtractionSelection) {
      expect(v).toBe(view);
      calls.push(selection);
      const result = sample(selection, end, calls.length % 2 === 1).data;
      change?.(result, calls.length);
      return result;
    },
  };
  const expand = (signal = live, actual = s, published = view) =>
    expandScope(reader, published, actual, inspection.items[0]!, signal);
  return { calls, expand, inspection };
}

test('east-only strips cross the negative seam, preserve geometry and exclusions, then verify the entire box', async () => {
  const { expand, calls, inspection } = setup();
  expect(inspection.blocked).toEqual([{ at: [-7, 6, 0], reason: '仅供识别' }]);
  expect(inspection.items[0]!.label).toContain('东');
  const next = await expand();
  expect(next).toEqual({
    ...scope,
    bounds: [
      [-12, 2, -7],
      [26, 10, 7],
    ],
  });
  expect(calls.map((c) => c.bounds)).toEqual([
    [
      [-1, 5, -3],
      [15, 8, 2],
    ],
    [
      [15, 5, -3],
      [31, 8, 2],
    ],
    next.bounds,
  ]);
  expect(calls[0]!.subtract).toEqual([
    [
      [-1, 6, 0],
      [-1, 6, 0],
    ],
  ]);
  expect(calls[1]!.subtract).toEqual([]);
  expect(calls.every((c) => c.mode === 'building' && c.geometry)).toBe(true);
  expect(scope.bounds[1]).toEqual([-1, 10, 7]);
});

test('extends above and east without losing the original depth', async () => {
  const { expand, calls } = setup([7, 18, 2]);
  expect((await expand()).bounds).toEqual([
    [-12, 2, -7],
    [9, 20, 7],
  ]);
  expect(calls[0]!.bounds[0][1]).toBe(10);
  expect(calls[1]!.bounds[0][1]).toBe(15);
  expect(calls[2]!.bounds[0][0]).toBe(-1);
});

test('search can inspect more context than the single-asset budget, but cannot publish an oversized item', async () => {
  const large: ExtractionSelection = {
    ...scope,
    bounds: [
      [-12, 2, -7],
      [-1, 40, 42],
    ],
  };
  const ok = setup([18, 38, 40], large);
  const result = await ok.expand();
  const volume = (s: ExtractionSelection) => selectionSize(s).reduce((n, v) => n * v, 1);
  expect(volume(result)).toBe(64350);
  expect(ok.calls.reduce((n, s) => n + volume(s), 0)).toBeGreaterThan(65536);
  const excess = setup([19, 38, 40], large);
  await expect(excess.expand()).rejects.toThrow(/分片复核/);
  expect(excess.calls.every((s) => volume(s) <= 65536)).toBe(true);
});
test('uses a verified margin within the current chunk without reading beyond the seam', async () => {
  const s: ExtractionSelection = {
    bounds: [
      [-12, 2, -7],
      [11, 10, 7],
    ],
    subtract: [],
  };
  const { expand, calls } = setup([12, 8, 2], s);
  expect((await expand()).bounds[1][0]).toBe(14);
  expect(calls.every((c) => c.bounds[1][0] <= 15)).toBe(true);
});

test.each([1, 2, 3])(
  'rejects a changed overlap in observation %i, including the last full check',
  async (turn) => {
    const { expand } = setup(undefined, scope, (data, n) => {
      if (n === turn)
        data.palette.find((p) => p.id === 'minecraft:bricks')!.properties = { variant: 'changed' };
    });
    await expect(expand()).rejects.toThrow(/重叠/);
  },
);

test('refuses malformed observations, newly blocked margins and stale scopes', async () => {
  const missing = setup(undefined, scope, (data) => {
    data.cells.pop();
  });
  await expect(missing.expand()).rejects.toThrow(/不完整/);
  const blocked = setup(undefined, scope, (data, n) => {
    if (n === 3) {
      const [slot] = data.cells.pop()!;
      data.blocked.push([slot, '不可迁移']);
    }
  });
  await expect(blocked.expand()).rejects.toThrow(/受阻/);
  const stale = setup();
  await expect(stale.expand(live, { ...scope, subtract: [] })).rejects.toThrow(/重新检查/);
  await expect(stale.expand(live, scope, { ...view })).rejects.toThrow(/重新检查/);
  expect(stale.calls).toHaveLength(0);
});

test('a cancelled reply or continuous exterior never publishes a clipped box', async () => {
  const controller = new AbortController();
  const cancelled = setup(undefined, scope, () => controller.abort());
  await expect(cancelled.expand(controller.signal)).rejects.toThrow();
  expect(cancelled.calls).toHaveLength(1);
  const joined = setup([200, 8, 2]);
  await expect(joined.expand()).rejects.toThrow(/分片复核/);
  expect(joined.calls.length).toBeLessThanOrEqual(12);
});
