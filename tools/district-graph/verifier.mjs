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

const {
  EXPECTED_BRIDGE_TRANSITION,
  cellKey,
  createRiverbendDistrictFixture,
  diffDistrictRuns,
  resolvePreviewResult,
  runDistrictGraph,
} = await import('../../packages/client/src/district-graph/index.ts');

export function verifyDistrictGraphContract() {
  const base = createRiverbendDistrictFixture();
  const initial = runDistrictGraph(base, { mode: 'whole' });
  const moved = runDistrictGraph(
    createRiverbendDistrictFixture({
      generation: 2,
      baseline: initial.snapshot,
      roadOffsetX: 12,
      ridgeOffsetX: -32,
    }),
    { previousCache: initial.cacheHashes },
  );
  const recolor = runDistrictGraph(
    createRiverbendDistrictFixture({
      generation: 3,
      baseline: moved.snapshot,
      roadOffsetX: 12,
      ridgeOffsetX: -32,
      pavingMaterial: 'minecraft:andesite',
      pavingColor: 'warm',
    }),
    { previousCache: moved.cacheHashes },
  );
  const badBridge = runDistrictGraph(
    createRiverbendDistrictFixture({
      baseline: initial.snapshot,
      bridge: { ...base.bridge, approachLength: 2 },
    }),
  );
  const lockedConflict = runDistrictGraph(
    createRiverbendDistrictFixture({
      baseline: initial.snapshot,
      plots: [
        {
          ...base.plots[0],
          locked: true,
          selectedCandidateId: 'north-optimal-blocking',
        },
        base.plots[1],
      ],
    }),
  );
  const evenFacade = runDistrictGraph(
    createRiverbendDistrictFixture({
      baseline: initial.snapshot,
      plots: [{ ...base.plots[0], facadeWidth: 30 }, base.plots[1]],
    }),
  );

  const forward = runDistrictGraph(base, { mode: 'partition_forward' });
  const shuffled = runDistrictGraph(base, { mode: 'partition_shuffled' });
  const cleared = runDistrictGraph(base, { mode: 'cleared_cache' });
  const stale = resolvePreviewResult(
    5,
    runDistrictGraph(createRiverbendDistrictFixture({ generation: 4 })),
  );

  const bridgeOk =
    initial.ok &&
    JSON.stringify(initial.bridgeTransitionWidths) === JSON.stringify(EXPECTED_BRIDGE_TRANSITION) &&
    initial.cells[cellKey(base.bridge.lockedLampPos)]?.block === 'owf:lamp_gas';
  const porchAndTreePreserved =
    moved.ok &&
    moved.cells[cellKey([-17, 64, -1])]?.owner === 'protected' &&
    moved.cells[cellKey([36, 64, 18])]?.owner === 'manual' &&
    moved.cells[cellKey([-10, 64, 0])] === undefined;
  const recolorNoResiting =
    recolor.ok &&
    JSON.stringify(recolor.plotAnchors) === JSON.stringify(moved.plotAnchors) &&
    recolor.nodeTraces.find((n) => n.nodeId === 'plot_siting')?.cacheHit === true;
  const deterministic =
    diffDistrictRuns(initial, forward).identical &&
    diffDistrictRuns(initial, shuffled).identical &&
    diffDistrictRuns(initial, cleared).identical;

  return {
    ok:
      bridgeOk &&
      porchAndTreePreserved &&
      recolorNoResiting &&
      deterministic &&
      !badBridge.ok &&
      badBridge.rolledBack &&
      !lockedConflict.ok &&
      lockedConflict.conflicts.some((c) => c.code === 'shared_access_conflict') &&
      !evenFacade.ok &&
      evenFacade.conflicts.some((c) => c.code === 'even_facade_center_conflict') &&
      !stale.accepted &&
      stale.reason === 'stale_generation',
    bridgeTransitionWidths: initial.bridgeTransitionWidths,
    backtracks: initial.backtracks.length,
    porchAndTreePreserved,
    recolorNoResiting,
    deterministic,
    badBridgeCode: badBridge.conflicts[0]?.code ?? null,
    lockedConflictCode: lockedConflict.conflicts[0]?.code ?? null,
    evenFacadeCode: evenFacade.conflicts[0]?.code ?? null,
    staleReason: stale.reason ?? null,
  };
}
