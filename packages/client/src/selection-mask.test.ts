import { expect, it } from 'vitest';
import {
  maskAction,
  parseMask,
  selectionStep,
  describeMask,
  type MaskSummary,
} from './selection-mask';
import type { Selection } from './voxels';
it('keeps the selected operation and edits only its coordinates', () => {
  const base: Selection = { min: [-4, 70, 0], max: [2, 71, 0] },
    box: Selection = { min: [4, 70, 0], max: [3, 70, 0] };
  const a = selectionStep(undefined, null, base, 'replace', true);
  const b = selectionStep(a, base, box, 'add', true);
  expect(b.ops.map((o) => o.min)).toEqual([base.min, box.max]);
  const c = selectionStep({ ...b, activeBoxId: 1 }, null, box, 'adjust', false);
  expect(c.ops[1]).toEqual(b.ops[1]);
  expect(c.ops[0]?.nonAirOnly).toBe(false);
  expect(a.ops[0]?.nonAirOnly).toBe(true);
  const action = maskAction(
    { action: 'preview', stroke: { ...base, brush: { id: 'minecraft:air' } } },
    c,
  );
  expect(action.action).toBe('masked');
  expect(() => maskAction({ action: 'protect', ...base }, c)).toThrow();
});
it('validates the exact canonical page mask before drawing it', () => {
  const data: MaskSummary = {
    totalCells: 3,
    nonAirCells: 2,
    activeBoxId: 3,
    pageMasks: [
      { page: [-1, 4, 0], key: '', slots: [1551], count: 1, nonAirCount: 1 },
      { page: [0, 4, 0], key: '', slots: [1537, 1538], count: 2, nonAirCount: 1 },
    ],
    bounds: [
      [-1, 70, 0],
      [2, 70, 0],
    ],
    conflict: null,
  };
  expect(describeMask(parseMask(data, 3)).isDiscontinuous).toBe(true);
  for (const bad of [
    { totalCells: 4 },
    { nonAirCells: 0 },
    { activeBoxId: 2 },
    { bounds: null },
    { pageMasks: data.pageMasks.slice().reverse() },
    { pageMasks: [data.pageMasks[0]!, { ...data.pageMasks[1]!, slots: [1538, 1538] }] },
  ]) {
    expect(() => parseMask({ ...data, ...bad }, 3)).toThrow();
  }
});
