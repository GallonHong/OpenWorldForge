import { describe, expect, it } from 'vitest';
import {
  createRiverValleyFactSnapshot,
  evaluateSuitability,
  S1898_HAND_CANDIDATES,
  SUITABILITY_PRESETS,
} from './index';

describe('suitability (P1-26)', () => {
  it('matches exact hand-calculated scores: 3D+2F -> 12/18 (A), 8D+2F -> 32/28 (B), 6D+2F -> 24/24 (A tie-break)', () => {
    const r32 = evaluateSuitability(S1898_HAND_CANDIDATES, SUITABILITY_PRESETS.warehouse);
    expect(r32.ok).toBe(true);
    expect(r32.readOnly).toBe(true);
    expect(r32.winnerId).toBe('A');
    expect(r32.ranked.map((c) => [c.id, c.totalScore])).toEqual([
      ['A', 12],
      ['B', 18],
    ]);
    expect(r32.excluded.map((c) => c.id)).toEqual(['C']);

    const r82 = evaluateSuitability(S1898_HAND_CANDIDATES, SUITABILITY_PRESETS.residence);
    expect(r82.winnerId).toBe('B');
    expect(r82.ranked.map((c) => [c.id, c.totalScore])).toEqual([
      ['B', 28],
      ['A', 32],
    ]);
    expect(r82.excluded.map((c) => c.id)).toEqual(['C']);

    const r62 = evaluateSuitability(S1898_HAND_CANDIDATES, {
      id: 'custom',
      label: '平分测试',
      distanceWeight: 6,
      earthworkWeight: 2,
    });
    expect(r62.winnerId).toBe('A');
    expect(r62.ranked.map((c) => [c.id, c.totalScore])).toEqual([
      ['A', 24],
      ['B', 24],
    ]);
    expect(r62.excluded.map((c) => c.id)).toEqual(['C']);

    // Input-order independence: reversed candidates yield identical ranking.
    const reversed = evaluateSuitability([...S1898_HAND_CANDIDATES].reverse(), {
      id: 'custom',
      label: '乱序平分',
      distanceWeight: 6,
      earthworkWeight: 2,
    });
    expect(reversed.ranked.map((c) => c.id)).toEqual(r62.ranked.map((c) => c.id));
    expect(reversed.winnerId).toBe('A');
  });

  it('rejects inflated/negative/NaN weights and preserves unknown columns and porch protection', () => {
    const snap = createRiverValleyFactSnapshot();
    expect(snap.readOnly).toBe(true);
    const unknownCell = snap.cells.find((c) => c.x === -20 && c.z === -8);
    expect(unknownCell?.groundY).toBeNull();
    const porchCell = snap.cells.find((c) => c.x === -17 && c.z === -1);
    expect(porchCell?.protectedConflict).toBe(true);

    for (const badW of [-1, Number.NaN, Number.POSITIVE_INFINITY, 9999]) {
      const res = evaluateSuitability(S1898_HAND_CANDIDATES, {
        id: 'custom',
        label: '异常权重',
        distanceWeight: badW,
        earthworkWeight: 2,
      });
      expect(res.ok).toBe(false);
    }
  });
});
