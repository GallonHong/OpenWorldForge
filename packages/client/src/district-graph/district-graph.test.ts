import { describe, expect, it } from 'vitest';
import {
  APPROVED_BRIDGE_TRANSITIONS,
  EXPECTED_BRIDGE_TRANSITION,
  cellKey,
  consumeApprovedBridgeTransition,
  createRiverbendDistrictFixture,
  diffDistrictRuns,
  fitBridgeTransitionWidths,
  resolvePreviewResult,
  rollbackToSnapshot,
  runDistrictGraph,
} from './index';

describe('district-graph (P1-28)', () => {
  it('D05: keeps 13->11->13 bridge taper, sidewalks, clearance, and locked lamp; rolls back infeasible approach', () => {
    const input = createRiverbendDistrictFixture();
    const okRun = runDistrictGraph(input);
    expect(okRun.ok).toBe(true);
    expect(okRun.bridgeTransitionWidths).toEqual(EXPECTED_BRIDGE_TRANSITION);
    expect(okRun.cells[cellKey(input.bridge.lockedLampPos)]?.owner).toBe('protected');
    expect(okRun.cells[cellKey(input.bridge.lockedLampPos)]?.block).toBe('owf:lamp_gas');
    expect(okRun.cells[cellKey([0, 60, 0])]?.block).toBe('minecraft:water');

    const badBridge = createRiverbendDistrictFixture({
      baseline: okRun.snapshot,
      bridge: { ...input.bridge, approachLength: 2 },
    });
    const badRun = runDistrictGraph(badBridge);
    expect(badRun.ok).toBe(false);
    expect(badRun.rolledBack).toBe(true);
    expect(badRun.conflicts.some((c) => c.code === 'infeasible_bridge_approach')).toBe(true);
    expect(badRun.cells[cellKey(input.bridge.lockedLampPos)]?.block).toBe('owf:lamp_gas');
    expect(badRun.cells).toEqual(okRun.cells);
  });

  it('D06: backtracks unlocked shared entrance conflict, reports locked conflict with rollback, and rejects even 30-block facade', () => {
    const base = createRiverbendDistrictFixture();
    const backtracked = runDistrictGraph(base);
    expect(backtracked.ok).toBe(true);
    expect(backtracked.backtracks.length).toBe(1);
    expect(backtracked.backtracks[0]?.fallbackCandidateId).toBe('north-alt-clear');
    expect(backtracked.plotAnchors['plot-shop-north']).toEqual([-4, 64, -4]);

    const lockedConflictInput = createRiverbendDistrictFixture({
      baseline: backtracked.snapshot,
      plots: [
        {
          ...base.plots[0],
          locked: true,
          selectedCandidateId: 'north-optimal-blocking',
        },
        base.plots[1],
      ],
    });
    const lockedRun = runDistrictGraph(lockedConflictInput);
    expect(lockedRun.ok).toBe(false);
    expect(lockedRun.rolledBack).toBe(true);
    expect(lockedRun.conflicts.some((c) => c.code === 'shared_access_conflict')).toBe(true);
    expect(rollbackToSnapshot(backtracked.snapshot).cells).toEqual(backtracked.cells);

    const evenFacade = createRiverbendDistrictFixture({
      baseline: backtracked.snapshot,
      plots: [{ ...base.plots[0], facadeWidth: 30 }, base.plots[1]],
    });
    const evenRun = runDistrictGraph(evenFacade);
    expect(evenRun.ok).toBe(false);
    expect(evenRun.conflicts.some((c) => c.code === 'even_facade_center_conflict')).toBe(true);
  });

  it('D07: partial recompute shifts road +12 and ridge -32 without touching porch or manual tree; paving-only leaves anchors fixed', () => {
    const initial = runDistrictGraph(createRiverbendDistrictFixture());
    expect(initial.ok).toBe(true);

    const moved = runDistrictGraph(
      createRiverbendDistrictFixture({
        generation: 2,
        baseline: initial.snapshot,
        roadOffsetX: 12,
        ridgeOffsetX: -32,
      }),
      { previousCache: initial.cacheHashes },
    );
    expect(moved.ok).toBe(true);
    // Old generator road cell cleared, manual porch and distant manual tree preserved.
    expect(moved.cells[cellKey([-10, 64, 0])]).toBeUndefined();
    expect(moved.cells[cellKey([2, 64, 0])]?.nodeId).toBe('paving_style');
    expect(moved.cells[cellKey([-17, 64, -1])]?.owner).toBe('protected');
    expect(moved.cells[cellKey([36, 64, 18])]?.owner).toBe('manual');
    expect(moved.cells[cellKey([-8, 72, 0])]?.nodeId).toBe('terrain_snapshot');
    // Instance IDs stay unique across pages.
    expect(new Set(moved.instanceIds).size).toBe(moved.instanceIds.length);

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
    expect(recolor.ok).toBe(true);
    expect(recolor.plotAnchors).toEqual(moved.plotAnchors);
    expect(recolor.nodeTraces.find((n) => n.nodeId === 'plot_siting')?.cacheHit).toBe(true);
    expect(recolor.nodeTraces.find((n) => n.nodeId === 'paving_style')?.recomputed).toBe(true);
  });

  it('D08: whole, forward, shuffled, and cleared-cache runs match identically; stale late responses and cancels are rejected', () => {
    const input = createRiverbendDistrictFixture({ generation: 5, roadOffsetX: 12 });
    const whole = runDistrictGraph(input, { mode: 'whole' });
    const forward = runDistrictGraph(input, { mode: 'partition_forward' });
    const shuffled = runDistrictGraph(input, { mode: 'partition_shuffled' });
    const cleared = runDistrictGraph(input, { mode: 'cleared_cache' });

    expect(diffDistrictRuns(whole, forward).identical).toBe(true);
    expect(diffDistrictRuns(whole, shuffled).identical).toBe(true);
    expect(diffDistrictRuns(whole, cleared).identical).toBe(true);

    const stale = runDistrictGraph(createRiverbendDistrictFixture({ generation: 4 }));
    const resolvedStale = resolvePreviewResult(5, stale);
    expect(resolvedStale.accepted).toBe(false);
    expect(resolvedStale.reason).toBe('stale_generation');
    expect(resolvedStale.result.recordHistory).toBe(false);

    const cancelled = runDistrictGraph(
      createRiverbendDistrictFixture({ generation: 6, cancelled: true }),
    );
    const resolvedCancel = resolvePreviewResult(5, cancelled);
    expect(resolvedCancel.accepted).toBe(false);
    expect(resolvedCancel.reason).toBe('cancelled');
    expect(resolvedCancel.result.recordHistory).toBe(false);
  });

  it('rejects missing required inputs and out-of-bounds writes cleanly', () => {
    const missing = runDistrictGraph({
      ...createRiverbendDistrictFixture(),
      seed: '',
      pavingMaterial: '',
    });
    expect(missing.ok).toBe(false);
    expect(missing.conflicts[0]?.code).toBe('missing_inputs');
    expect(missing.conflicts[0]?.missingFields).toEqual(
      expect.arrayContaining(['seed', 'pavingMaterial']),
    );

    const oob = runDistrictGraph(
      createRiverbendDistrictFixture({
        allowedWriteBounds: { min: [-2, 60, -2], max: [2, 70, 2] },
      }),
    );
    expect(oob.ok).toBe(false);
    expect(oob.rolledBack).toBe(true);
    expect(oob.conflicts.some((c) => c.code === 'write_out_of_bounds')).toBe(true);
  });

  it('consumes approved bridge transition slices for 9->7, 11->7, parity rejection, short approach, and extended approach without stretching', () => {
    // 9 -> 7 over 8 blocks.
    expect(fitBridgeTransitionWidths(9, 7, 8)).toEqual([7, 7, 7, 9, 9, 9, 9, 9]);
    // 11 -> 7 over 8 blocks (matches approved Rust Transition::fit/at review).
    expect(fitBridgeTransitionWidths(11, 7, 8)).toEqual([7, 9, 9, 9, 9, 11, 11, 11]);
    // Extended approach (12 blocks) holds outer width after requiredApproach=8 without stretching.
    expect(fitBridgeTransitionWidths(9, 7, 12)).toEqual([7, 7, 7, 9, 9, 9, 9, 9, 9, 9, 9, 9]);
    expect(fitBridgeTransitionWidths(11, 7, 10)).toEqual([7, 9, 9, 9, 9, 11, 11, 11, 11, 11]);
    // Odd parity -> half_block_shift.
    const odd = consumeApprovedBridgeTransition(10, 7, 8);
    expect(odd.ok).toBe(false);
    if (!odd.ok) expect(odd.code).toBe('half_block_shift');
    // Short approach -> short_approach.
    const short = consumeApprovedBridgeTransition(11, 7, 6);
    expect(short.ok).toBe(false);
    if (!short.ok) expect(short.code).toBe('short_approach');
    // Unapproved pair without injected slice -> missing_approved_slice (never invents taper math).
    const unapproved = consumeApprovedBridgeTransition(13, 7, 8);
    expect(unapproved.ok).toBe(false);
    if (!unapproved.ok) expect(unapproved.code).toBe('missing_approved_slice');

    // Graph run using injected approved 11->7 slice keeps whole/shuffled/cleared runs identical.
    const input11 = createRiverbendDistrictFixture({
      bridge: {
        ...createRiverbendDistrictFixture().bridge,
        outerCarriageway: 11,
        innerCarriageway: 7,
        approachLength: 8,
        approvedTransition: APPROVED_BRIDGE_TRANSITIONS['11->7'],
      },
    });
    const whole = runDistrictGraph(input11, { mode: 'whole' });
    const shuffled = runDistrictGraph(input11, { mode: 'partition_shuffled' });
    const cleared = runDistrictGraph(input11, { mode: 'cleared_cache' });
    expect(whole.ok).toBe(true);
    expect(whole.bridgeTransitionWidths).toEqual([7, 9, 9, 9, 9, 11, 11, 11]);
    expect(diffDistrictRuns(whole, shuffled).identical).toBe(true);
    expect(diffDistrictRuns(whole, cleared).identical).toBe(true);
  });
});
