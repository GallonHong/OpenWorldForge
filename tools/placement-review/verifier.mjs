import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(id, ctx, next) {
    if (id.startsWith('.') && ctx.parentURL?.startsWith('file:')) {
      for (const suffix of ['.ts', '/index.ts']) {
        const url = new URL(id + suffix, ctx.parentURL);
        if (existsSync(url)) return next(url.href, ctx);
      }
    }
    return next(id, ctx);
  },
});

const { PlacementReviewSession, planWarehousePlacement, WAREHOUSE_FIXTURES } =
  await import('../../packages/client/src/placement-review/index.ts');

export function verifyPlacementReviewContract() {
  const ctx = {
    baseRevision: 1,
    expectedRevision: 1,
    searchBudget: 500,
    roadAnchors: [[-10, 0]],
    blockedCells: [[-12, -2]],
    manualPorchCells: [[-17, 64, -1]],
    waterCells: [[-6, 0]],
    foundationMinY: 61,
  };
  const fallback = planWarehousePlacement(
    WAREHOUSE_FIXTURES.annotated_single_entrance,
    [-14, 65, -2],
    ctx,
  );
  const missing = planWarehousePlacement(WAREHOUSE_FIXTURES.missing_entrance, [-14, 65, -2], ctx);
  const stale = planWarehousePlacement(
    WAREHOUSE_FIXTURES.annotated_single_entrance,
    [-14, 65, -2],
    {
      ...ctx,
      baseRevision: 2,
    },
  );
  const budget19 = planWarehousePlacement(
    WAREHOUSE_FIXTURES.annotated_single_entrance,
    [0, 65, 0],
    {
      ...ctx,
      roadAnchors: [[10, 0]],
      blockedCells: [],
      waterCells: [],
      manualPorchCells: [],
      searchBudget: 19,
    },
  );
  const budget20 = planWarehousePlacement(
    WAREHOUSE_FIXTURES.annotated_single_entrance,
    [0, 65, 0],
    {
      ...ctx,
      roadAnchors: [[10, 0]],
      blockedCells: [],
      waterCells: [],
      manualPorchCells: [],
      searchBudget: 20,
    },
  );
  const budget500 = planWarehousePlacement(
    WAREHOUSE_FIXTURES.annotated_single_entrance,
    [0, 65, 0],
    {
      ...ctx,
      roadAnchors: [[10, 0]],
      blockedCells: [],
      waterCells: [],
      manualPorchCells: [],
      searchBudget: 500,
    },
  );
  const s = new PlacementReviewSession();
  if (fallback.ok) s.commit(fallback.alternatives[0]);
  const undone = s.undo() === null;
  return {
    ok:
      fallback.ok &&
      fallback.alternatives[0].rotation !== 0 &&
      missing.code === 'missing_entrance_marker' &&
      stale.code === 'stale_request' &&
      budget19.code === 'search_budget_exceeded' &&
      budget20.code === 'search_budget_exceeded' &&
      budget500.ok &&
      undone,
    fallbackRotation: fallback.alternatives[0]?.rotation ?? null,
    failureCodes: [missing.code, stale.code, budget19.code, budget20.code],
    checkedNodes: {
      b19: budget19.checkedNodes,
      b20: budget20.checkedNodes,
      b500: budget500.checkedNodes,
    },
    undone,
  };
}
