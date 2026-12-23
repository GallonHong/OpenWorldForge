import { describe, expect, it } from 'vitest';
import {
  buildCrossSectionSegments,
  buildInheritanceRows,
  createS03BaseLayers,
  formatApproachSequence,
  INCOMPLETE_MATERIAL_PRESET,
  planBridgeCrossSection,
  presetRoles,
  resolveRoadStyleFields,
  ROAD_SCENARIOS,
  RoadStyleSession,
  SMART_BRIDGE_ROAD_FIXTURE,
  STYLE_PRESETS,
  summarizeCrossSectionStatus,
} from './index';

describe('road-styles (P1-18 S03 & S04 road portion)', () => {
  it('S03: switches harbor stone road to modern while keeping lamp locked and marking explicitly none', () => {
    const session = new RoadStyleSession(createS03BaseLayers());
    const sourceBefore = session.getSourceRoadSnapshot();

    const preview = session.previewPresetOnLayer('road', 'modern');
    expect(preview.resolution.fields.road_surface.value).toBe('minecraft:gray_concrete');
    expect(preview.resolution.fields.road_surface.source).toBe('road');
    // Lamp stays locked to Victorian gas lantern.
    expect(preview.resolution.fields.lamp.value).toBe('minecraft:lantern[hanging=false]');
    expect(preview.resolution.fields.lamp.source).toBe('locked');
    expect(preview.resolution.fields.lamp.locked).toBe(true);
    // Instance lane_marking remains explicit 'none' and stops inheritance from modern preset.
    expect(preview.resolution.fields.lane_marking.value).toBe('none');
    expect(preview.resolution.fields.lane_marking.source).toBe('instance');
    expect(preview.resolution.fields.lane_marking.explicitNone).toBe(true);

    // Cancel produces zero writes and leaves revision unchanged.
    const afterCancel = session.cancel();
    expect(session.getRevision()).toBe(0);
    expect(afterCancel.fields.road_surface.value).toBe('minecraft:stone_bricks');

    // Apply, verify source preset object wasn't mutated, and reset instance marking back to inherit.
    const p2 = session.previewPresetOnLayer('road', 'modern');
    session.commit(p2.id);
    expect(session.getRevision()).toBe(1);
    expect(STYLE_PRESETS.victorian_harbor.roles.road_surface).toBe('minecraft:stone_bricks');
    expect(sourceBefore.road_surface).toBe('minecraft:stone_bricks');

    const reset = session.previewSetRole('instance', 'lane_marking', undefined);
    expect(reset.resolution.fields.lane_marking.value).toBe('minecraft:white_concrete');
    expect(reset.resolution.fields.lane_marking.source).toBe('road');
    session.commit(reset.id);
    expect(session.undo().fields.lane_marking.value).toBe('none');
  });

  it('S04: matches Rust Transition::fit/at across entire transition, rejects 12-block odd parity, handles 13-block passthrough and long approaches', () => {
    const okPlan = planBridgeCrossSection(ROAD_SCENARIOS.s04_standard_13_to_11.crossSection);
    expect(okPlan.ok).toBe(true);
    expect(okPlan.zeroWrite).toBe(false);
    expect(okPlan.effectiveRun).toBe(8);
    expect(okPlan.outer).toEqual(SMART_BRIDGE_ROAD_FIXTURE.expected.outer);
    expect(okPlan.interior).toEqual(SMART_BRIDGE_ROAD_FIXTURE.expected.interior);
    expect(okPlan.centerlineShift).toBe(0);
    expect(okPlan.deckCells).toBe(187);
    expect(okPlan.deckPages).toBe(4);

    // Full north transition (near bridge -> far): exact match with crates/world/src/roads.rs
    const northWidths = okPlan.slices
      .filter((s) => s.zone === 'north_approach')
      .reverse()
      .map((s) => s.carriageway);
    const deckWidths = okPlan.slices.filter((s) => s.zone === 'deck').map((s) => s.carriageway);
    const southWidths = okPlan.slices
      .filter((s) => s.zone === 'south_approach')
      .map((s) => s.carriageway);
    expect(northWidths).toEqual([7, 7, 7, 9, 9, 9, 9, 9]);
    expect(southWidths).toEqual([7, 7, 7, 9, 9, 9, 9, 9]);
    expect(deckWidths).toHaveLength(17);
    expect(deckWidths.every((w) => w === 7)).toBe(true);
    expect(formatApproachSequence(okPlan, 'north_approach')).toBe('7·7·7·9·9·9·9·9');
    expect(formatApproachSequence(okPlan, 'south_approach')).toBe('7·7·7·9·9·9·9·9');

    // Symmetric per-block steps: adjacent slice delta is always 0 or +/-2.
    for (let i = 1; i < okPlan.slices.length; i++) {
      const diff = Math.abs(okPlan.slices[i]!.carriageway - okPlan.slices[i - 1]!.carriageway);
      expect(diff === 0 || diff === 2).toBe(true);
    }

    // 12-block opening against 2+9+2 (width 13) MUST be rejected with half_block_shift.
    const parity = planBridgeCrossSection(ROAD_SCENARIOS.opening_12_half_block_shift.crossSection);
    expect(parity.ok).toBe(false);
    expect(parity.zeroWrite).toBe(true);
    expect(parity.errorCode).toBe('half_block_shift');
    expect(parity.centerlineShift).toBe(0.5);
    expect(parity.slices).toHaveLength(0);
    expect(parity.blockedEnds).toHaveLength(2);
    expect(parity.blockedEnds[0]?.suggestedFix).toContain('11 或 13');
    expect(summarizeCrossSectionStatus(parity)).toContain('half_block_shift');

    // 13-block opening needs no taper (effectiveRun = 0) even with short approaches.
    const pass = planBridgeCrossSection(ROAD_SCENARIOS.opening_13_passthrough.crossSection);
    expect(pass.ok).toBe(true);
    expect(pass.effectiveRun).toBe(0);
    expect(pass.slices.every((s) => s.carriageway === 9)).toBe(true);

    // Long approach (12 blocks) runs transition over nearest 8 and stays full width beyond.
    const longPlan = planBridgeCrossSection(ROAD_SCENARIOS.long_approach_12.crossSection);
    expect(longPlan.ok).toBe(true);
    expect(
      longPlan.slices
        .filter((s) => s.zone === 'north_approach')
        .reverse()
        .map((s) => s.carriageway),
    ).toEqual([7, 7, 7, 9, 9, 9, 9, 9, 9, 9, 9, 9]);
    expect(
      longPlan.slices.filter((s) => s.zone === 'south_approach').map((s) => s.carriageway),
    ).toEqual([7, 7, 7, 9, 9, 9, 9, 9, 9, 9, 9, 9]);

    // Multi-step taper: outer 2+11+2 (15) -> opening 11 (interior 2+7+2), difference 4, steps 2, run 8.
    const multiStep = planBridgeCrossSection({
      ...ROAD_SCENARIOS.s04_standard_13_to_11.crossSection,
      carriageway: 11,
      openingWidth: 11,
    });
    expect(multiStep.ok).toBe(true);
    expect(
      multiStep.slices
        .filter((s) => s.zone === 'north_approach')
        .reverse()
        .map((s) => s.carriageway),
    ).toEqual([7, 9, 9, 9, 9, 11, 11, 11]);

    // Short approach rejection with explicit deficit and suggested fix.
    const blocked = planBridgeCrossSection(ROAD_SCENARIOS.short_approach_north.crossSection);
    expect(blocked.ok).toBe(false);
    expect(blocked.zeroWrite).toBe(true);
    expect(blocked.errorCode).toBe('short_approach');
    expect(blocked.blockedEnds).toHaveLength(1);
    expect(blocked.blockedEnds[0]).toMatchObject({
      end: 'north',
      required: 8,
      available: 4,
      deficit: 4,
    });
    expect(blocked.blockedEnds[0]?.suggestedFix).toContain('8 格');
    expect(summarizeCrossSectionStatus(blocked)).toContain('零写入');
  });

  it('handles asymmetric sidewalks, mirror swap, dual-end conflict modes, and missing materials', () => {
    const asym = planBridgeCrossSection(ROAD_SCENARIOS.asymmetric_1_9_3.crossSection);
    expect(asym.ok).toBe(true);
    expect(asym.outer).toEqual([1, 9, 3]);
    expect(asym.interior).toEqual([1, 7, 3]);

    const mirrored = planBridgeCrossSection(ROAD_SCENARIOS.mirrored_asymmetric.crossSection);
    expect(mirrored.ok).toBe(true);
    expect(mirrored.mirrored).toBe(true);
    expect(mirrored.outer).toEqual([3, 9, 1]);
    expect(mirrored.interior).toEqual([3, 7, 1]);
    // Mirrored swaps north/south approach lengths (10/8 -> 8/10).
    expect(
      mirrored.slices
        .filter((s) => s.zone === 'north_approach')
        .reverse()
        .map((s) => s.carriageway),
    ).toEqual([7, 7, 7, 9, 9, 9, 9, 9]);
    expect(
      mirrored.slices.filter((s) => s.zone === 'south_approach').map((s) => s.carriageway),
    ).toEqual([7, 7, 7, 9, 9, 9, 9, 9, 9, 9]);

    const conflict = planBridgeCrossSection(ROAD_SCENARIOS.dual_end_conflict.crossSection);
    expect(conflict.styleConflict.detected).toBe(true);
    expect(conflict.styleConflict.mode).toBe('transition');
    const followNorth = planBridgeCrossSection({
      ...ROAD_SCENARIOS.dual_end_conflict.crossSection,
      conflictMode: 'follow_north',
    });
    expect(followNorth.slices.every((s) => s.style === 'victorian_harbor')).toBe(true);

    const missing = resolveRoadStyleFields({ road: presetRoles(INCOMPLETE_MATERIAL_PRESET) });
    expect(missing.ok).toBe(false);
    expect(missing.missingRoles).toEqual(['sidewalk', 'parapet']);
    expect(missing.fields.road_surface.value).toBe('minecraft:gray_concrete');

    // Offline UI view-model checks.
    const rows = buildInheritanceRows(missing, '缺失');
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.role)).toEqual(['sidewalk', 'parapet']);
    const segs = buildCrossSectionSegments(mirrored.interior);
    expect(segs.map((s) => s.width)).toEqual([3, 7, 1]);
  });

  it('verifies all 7 precedence levels in strict order', () => {
    const res = resolveRoadStyleFields({
      master: { road_surface: 'm', lamp: 'm' },
      variant: { road_surface: 'v' },
      world: { road_surface: 'w' },
      district: { road_surface: 'd' },
      road: { road_surface: 'r' },
      instance: { road_surface: 'i' },
      locked: { road_surface: 'l' },
    });
    expect(res.fields.road_surface.value).toBe('l');
    expect(res.fields.road_surface.trail.map((t) => t.source)).toEqual([
      'locked',
      'instance',
      'road',
      'district',
      'world',
      'variant',
      'master',
    ]);
    expect(res.fields.lamp.source).toBe('master');
  });
});
