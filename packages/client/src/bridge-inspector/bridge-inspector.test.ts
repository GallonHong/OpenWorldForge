import { describe, expect, it } from 'vitest';
import {
  AMBIGUOUS_SNAP_CANDIDATES,
  BridgeInspectorSession,
  buildSyntheticCableSample,
  evaluateBridgeSnap,
  formatSnapBadge,
  inspectBridgeProfile,
  mirrorBridgeSockets,
  SMART_BRIDGE_SPEC,
  summarizeDiagnostics,
  VALID_SNAP_CANDIDATES,
} from './index';

describe('bridge-inspector (P1-19 S04-S06)', () => {
  it('S04/S05: snaps valid sockets, mirrors asymmetric sidewalks, rejects bad cases cleanly', () => {
    const ok = evaluateBridgeSnap(SMART_BRIDGE_SPEC, VALID_SNAP_CANDIDATES, {
      underBridgeWaterbedKnown: true,
      observedMinAirClearance: 7,
      rawSeamLampCount: 4,
    });
    expect(ok.ok).toBe(true);
    expect(ok.zeroWrite).toBe(false);
    expect(ok.deduplicatedLamps).toBe(2);
    expect(formatSnapBadge(ok)).toContain('通过');

    // Mirror asymmetric bridge (1 + 9 + 3 -> 3 + 9 + 1).
    const asym = {
      ...SMART_BRIDGE_SPEC,
      north: { ...SMART_BRIDGE_SPEC.north, leftSidewalk: 1, rightSidewalk: 3 },
      south: { ...SMART_BRIDGE_SPEC.south, leftSidewalk: 1, rightSidewalk: 3 },
    };
    const mirrored = mirrorBridgeSockets(asym, 'x');
    expect(mirrored.north.leftSidewalk).toBe(3);
    expect(mirrored.north.rightSidewalk).toBe(1);

    // Ambiguous tied candidates MUST be rejected, never auto-picked.
    const amb = evaluateBridgeSnap(SMART_BRIDGE_SPEC, AMBIGUOUS_SNAP_CANDIDATES, {
      underBridgeWaterbedKnown: true,
      observedMinAirClearance: 7,
    });
    expect(amb.ok).toBe(false);
    expect(
      amb.issues.some((i) => i.code === 'ambiguous_candidates' && i.endpoint === 'north'),
    ).toBe(true);

    // No candidate on south.
    const noSouth = evaluateBridgeSnap(
      SMART_BRIDGE_SPEC,
      VALID_SNAP_CANDIDATES.filter((c) => c.endpoint === 'north'),
      { underBridgeWaterbedKnown: true, observedMinAirClearance: 7 },
    );
    expect(noSouth.issues.some((i) => i.code === 'no_candidate' && i.endpoint === 'south')).toBe(
      true,
    );

    // Unknown waterbed + low clearance + forbidden under-bridge fill + locked tower.
    const bad = evaluateBridgeSnap(
      {
        ...SMART_BRIDGE_SPEC,
        north: { ...SMART_BRIDGE_SPEC.north, approachLength: 4 },
        towerLocked: true,
      },
      [
        {
          ...VALID_SNAP_CANDIDATES[0]!,
          landingY: 75, // exceeds maxElevationDelta=2
        },
        VALID_SNAP_CANDIDATES[1]!,
      ],
      {
        underBridgeWaterbedKnown: false,
        observedMinAirClearance: 4,
        candidateFillsUnderBridge: true,
      },
    );
    const codes = new Set(bad.issues.map((i) => i.code));
    expect(codes.has('unknown_ground')).toBe(true);
    expect(codes.has('insufficient_clearance')).toBe(true);
    expect(codes.has('under_bridge_fill_forbidden')).toBe(true);
    expect(codes.has('locked_tower_conflict')).toBe(true);
    expect(codes.has('elevation_exceeded')).toBe(true);
    expect(bad.zeroWrite).toBe(true);
  });

  it('locates broken cable, hanging suspender, and missing walkway interior evidence', () => {
    const sample = buildSyntheticCableSample();
    const res = inspectBridgeProfile(sample.blocks, SMART_BRIDGE_SPEC, {
      expectedCableLine: sample.expectedCableLine,
      expectedSuspenders: sample.expectedSuspenders,
    });
    expect(res.deckContinuous).toBe(true);
    expect(res.minAirClearance).toBe(7);
    expect(res.walkwayInteriorStatus).toBe('unknown');
    expect(res.playerWalkability).toBe('unverified_requires_client');
    expect(res.diagnostics.some((d) => d.kind === 'broken_cable')).toBe(true);
    expect(res.diagnostics.some((d) => d.kind === 'hanging_suspender')).toBe(true);
    expect(res.repairCandidates.length).toBeGreaterThanOrEqual(2);
    expect(summarizeDiagnostics(res).errors).toBe(2);
  });

  it('S06: rejects stale preview, surfaces hand-edit conflicts, cleans only owned cells, and undoes atomically', () => {
    const s = new BridgeInspectorSession([
      { coord: [0, 68, 0], state: 'minecraft:stone_bricks', owner: 'bridge-a' },
      { coord: [1, 68, 0], state: 'minecraft:stone_bricks', owner: 'bridge-a' },
      { coord: [2, 68, 0], state: 'minecraft:glass', owner: 'other-shop' },
    ]);

    const stale = s.createPreview(
      'bridge-a',
      '重铺桥面',
      [
        {
          coord: [0, 68, 0],
          previous: 'minecraft:stone_bricks',
          blockState: 'minecraft:gray_concrete',
          cancellable: true,
          reason: '换材',
        },
      ],
      [
        [1, 68, 0],
        [2, 68, 0],
      ], // 2,68,0 belongs to other-shop, must NOT be cleared!
    );
    expect(stale.ownedCellsToClear).toEqual([[1, 68, 0]]);

    // Mutate road -> old preview becomes stale and MUST be rejected.
    s.mutateRoadRevision();
    expect(s.commitPreview(stale).code).toBe('stale_preview');
    expect(s.getBlock([0, 68, 0]).state).toBe('minecraft:stone_bricks');

    // Hand-edit [0,68,0] -> conflict reported cell-by-cell.
    s.applyHandEdit([0, 68, 0], 'minecraft:stained_glass');
    const conflictPrev = s.createPreview('bridge-a', '冲突测试', [
      {
        coord: [0, 68, 0],
        previous: 'minecraft:stone_bricks',
        blockState: 'minecraft:gray_concrete',
        cancellable: true,
        reason: '换材',
      },
    ]);
    expect(conflictPrev.handEditedConflicts).toHaveLength(1);
    expect(s.commitPreview(conflictPrev).code).toBe('hand_edit_conflict');
    s.cancelPreview();

    // Non-conflicting update cleans only bridge-a cell [1,68,0], leaving other-shop [2,68,0] untouched.
    const clean = s.createPreview(
      'bridge-a',
      '安全移位',
      [
        {
          coord: [0, 68, 1],
          previous: null,
          blockState: 'minecraft:gray_concrete',
          cancellable: true,
          reason: '移位',
        },
      ],
      [
        [1, 68, 0],
        [2, 68, 0],
      ],
    );
    const committed = s.commitPreview(clean);
    expect(committed.ok).toBe(true);
    expect(committed.clearedOwnedCount).toBe(1);
    expect(s.getBlock([1, 68, 0]).state).toBeNull();
    expect(s.getBlock([2, 68, 0]).owner).toBe('other-shop');

    // Undo restores both blocks and ownership bindings atomically.
    s.undo();
    expect(s.getBlock([1, 68, 0])).toEqual({ state: 'minecraft:stone_bricks', owner: 'bridge-a' });
    expect(s.getBlock([0, 68, 1]).state).toBeNull();
  });
});
