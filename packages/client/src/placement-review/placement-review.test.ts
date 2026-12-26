import { describe, expect, it } from 'vitest';
import { PlacementReviewSession, planWarehousePlacement, WAREHOUSE_FIXTURES } from './index';

describe('placement-review (P1-27)', () => {
  const baseCtx = {
    baseRevision: 1,
    expectedRevision: 1,
    searchBudget: 500,
    roadAnchors: [[-10, 0] as const],
    blockedCells: [] as const,
    manualPorchCells: [[-17, 64, -1] as const],
    waterCells: [[-6, 0] as const],
    foundationMinY: 61,
  };

  it('switches to fallback alternative when primary entrance is blocked and preserves strata/water/porch', () => {
    const masterBefore = JSON.stringify(WAREHOUSE_FIXTURES.annotated_single_entrance);
    const res = planWarehousePlacement(
      WAREHOUSE_FIXTURES.annotated_single_entrance,
      [-14, 65, -2],
      {
        ...baseCtx,
        // Block primary rotation=0 entrance [-12, -2] so planner selects an alternate orientation.
        blockedCells: [[-12, -2]],
      },
    );
    expect(res.ok).toBe(true);
    expect(res.alternatives.length).toBeGreaterThanOrEqual(1);
    expect(res.alternatives.length).toBeLessThanOrEqual(3);
    expect(res.alternatives[0]?.rotation).not.toBe(0);
    // Deep strata (y < 61), water, and manual porch never touched.
    for (const alt of res.alternatives) {
      expect(alt.earthworkWrites.every((p) => p[1] >= 61)).toBe(true);
      expect(alt.earthworkWrites.some((p) => p[0] === -17 && p[1] === 64 && p[2] === -1)).toBe(
        false,
      );
      expect(alt.roadPath.some((p) => p[0] === -6 && p[1] === 0)).toBe(false);
    }
    expect(JSON.stringify(WAREHOUSE_FIXTURES.annotated_single_entrance)).toBe(masterBefore);

    // Single undo + save/reopen.
    const session = new PlacementReviewSession();
    session.commit(res.alternatives[0]!);
    const reopened = PlacementReviewSession.restore(session.serialize());
    expect(reopened.getApplied()?.id).toBe(res.alternatives[0]!.id);
    expect(reopened.undo()).toBeNull();
  });

  it('rejects missing entrance, all blocked entrances, stale request, and low budget cleanly', () => {
    const missing = planWarehousePlacement(
      WAREHOUSE_FIXTURES.missing_entrance,
      [-14, 65, -2],
      baseCtx,
    );
    expect(missing.ok).toBe(false);
    expect(missing.code).toBe('missing_entrance_marker');

    const stale = planWarehousePlacement(
      WAREHOUSE_FIXTURES.annotated_single_entrance,
      [-14, 65, -2],
      {
        ...baseCtx,
        baseRevision: 2,
      },
    );
    expect(stale.ok).toBe(false);
    expect(stale.code).toBe('stale_request');

    const lowBudget = planWarehousePlacement(
      WAREHOUSE_FIXTURES.annotated_single_entrance,
      [-14, 65, -2],
      {
        ...baseCtx,
        searchBudget: 5,
      },
    );
    expect(lowBudget.ok).toBe(false);
    expect(lowBudget.code).toBe('search_budget_exceeded');

    const allBlocked = planWarehousePlacement(WAREHOUSE_FIXTURES.dual_entrance, [-14, 65, -2], {
      ...baseCtx,
      blockedCells: [
        [-12, -2],
        [-12, 2],
        [-10, 0],
        [-14, 0],
      ],
    });
    expect(allBlocked.ok).toBe(false);
    expect(allBlocked.code).toBe('all_entrances_blocked');
    expect(allBlocked.searchExhausted).toBe(false);
    expect(allBlocked.blockedCoords.length).toBeGreaterThan(0);
  });

  it('distinguishes budget exhaustion from proven no-path across budgets 19, 20, and 500 with a request-wide budget', () => {
    const masterBefore = JSON.stringify(WAREHOUSE_FIXTURES.annotated_single_entrance);
    const reproCtx = {
      baseRevision: 1,
      expectedRevision: 1,
      roadAnchors: [[10, 0] as const],
      blockedCells: [] as const,
      manualPorchCells: [] as const,
      waterCells: [] as const,
      foundationMinY: 61,
    };

    const b19 = planWarehousePlacement(WAREHOUSE_FIXTURES.annotated_single_entrance, [0, 65, 0], {
      ...reproCtx,
      searchBudget: 19,
    });
    expect(b19.ok).toBe(false);
    expect(b19.zeroWrite).toBe(true);
    expect(b19.code).toBe('search_budget_exceeded');
    expect(b19.searchExhausted).toBe(true);
    expect(b19.checkedNodes).toBeLessThanOrEqual(19);

    const b20 = planWarehousePlacement(WAREHOUSE_FIXTURES.annotated_single_entrance, [0, 65, 0], {
      ...reproCtx,
      searchBudget: 20,
    });
    expect(b20.ok).toBe(false);
    expect(b20.zeroWrite).toBe(true);
    expect(b20.code).toBe('search_budget_exceeded');
    expect(b20.searchExhausted).toBe(true);
    expect(b20.checkedNodes).toBeLessThanOrEqual(20);

    const b500 = planWarehousePlacement(WAREHOUSE_FIXTURES.annotated_single_entrance, [0, 65, 0], {
      ...reproCtx,
      searchBudget: 500,
    });
    expect(b500.ok).toBe(true);
    expect(b500.alternatives.length).toBeGreaterThanOrEqual(1);
    expect(b500.checkedNodes).toBeLessThanOrEqual(500);
    expect(JSON.stringify(WAREHOUSE_FIXTURES.annotated_single_entrance)).toBe(masterBefore);
  });
});
