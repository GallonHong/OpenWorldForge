// Offline contract verifier for P1-18 road styles & cross-sections (S03 + S04 road portion).
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { TOWER_BRIDGE_SPEC } from '../arnis/upstream.mjs';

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
  createS03BaseLayers,
  planBridgeCrossSection,
  ROAD_SCENARIOS,
  RoadStyleSession,
  STYLE_PRESETS,
} = await import('../../packages/client/src/road-styles/index.ts');

export function loadSmartBridgeContract() {
  return JSON.parse(readFileSync(resolve('contracts/smart-bridge.example.json'), 'utf8'));
}

export function verifyRoadStylesContract() {
  const contract = loadSmartBridgeContract();
  const session = new RoadStyleSession(createS03BaseLayers());
  const preview = session.previewPresetOnLayer('road', 'modern');
  const s03Ok =
    preview.resolution.fields.road_surface.value === 'minecraft:gray_concrete' &&
    preview.resolution.fields.lamp.source === 'locked' &&
    preview.resolution.fields.lane_marking.value === 'none' &&
    preview.resolution.fields.lane_marking.source === 'instance';
  session.cancel();
  const cancelZeroWrite = session.getRevision() === 0;

  const standard = planBridgeCrossSection({
    leftSidewalk: contract.road.left,
    carriageway: contract.road.carriageway,
    rightSidewalk: contract.road.right,
    minCarriageway: contract.road.minCarriageway,
    minSidewalk: 2,
    openingWidth: contract.road.opening,
    requiredApproach: contract.road.approach,
    northApproach: 8,
    southApproach: 8,
    deckMin: contract.deck.min,
    deckMax: contract.deck.max,
  });

  const opening12 = planBridgeCrossSection(ROAD_SCENARIOS.opening_12_half_block_shift.crossSection);
  const opening13 = planBridgeCrossSection(ROAD_SCENARIOS.opening_13_passthrough.crossSection);
  const longApproach = planBridgeCrossSection(ROAD_SCENARIOS.long_approach_12.crossSection);
  const blocked = planBridgeCrossSection(ROAD_SCENARIOS.short_approach_north.crossSection);
  const mirrored = planBridgeCrossSection(ROAD_SCENARIOS.mirrored_asymmetric.crossSection);

  const northSequence = (plan) =>
    plan.slices
      .filter((s) => s.zone === 'north_approach')
      .reverse()
      .map((s) => s.carriageway);
  const southSequence = (plan) =>
    plan.slices.filter((s) => s.zone === 'south_approach').map((s) => s.carriageway);

  const stdNorth = northSequence(standard);
  const stdSouth = southSequence(standard);
  const expectedStd = [7, 7, 7, 9, 9, 9, 9, 9];
  const stdSeqOk =
    stdNorth.length === expectedStd.length &&
    stdNorth.every((w, i) => w === expectedStd[i]) &&
    stdSouth.length === expectedStd.length &&
    stdSouth.every((w, i) => w === expectedStd[i]);

  return {
    ok:
      s03Ok &&
      cancelZeroWrite &&
      standard.ok &&
      stdSeqOk &&
      standard.deckCells === contract.expected.deckCells &&
      standard.deckPages === contract.expected.deckPages &&
      !opening12.ok &&
      opening12.zeroWrite &&
      opening12.errorCode === 'half_block_shift' &&
      opening13.ok &&
      opening13.effectiveRun === 0 &&
      longApproach.ok &&
      northSequence(longApproach).length === 12 &&
      !blocked.ok &&
      blocked.zeroWrite &&
      blocked.errorCode === 'short_approach' &&
      mirrored.ok &&
      mirrored.outer[0] === 3 &&
      mirrored.outer[2] === 1 &&
      northSequence(mirrored).length === 8 &&
      southSequence(mirrored).length === 10,
    s03Ok,
    cancelZeroWrite,
    presets: Object.keys(STYLE_PRESETS),
    standard: {
      outer: standard.outer,
      interior: standard.interior,
      effectiveRun: standard.effectiveRun,
      centerlineShift: standard.centerlineShift,
      northWidths: stdNorth,
      southWidths: stdSouth,
      deckCells: standard.deckCells,
      deckPages: standard.deckPages,
    },
    opening12: {
      ok: opening12.ok,
      zeroWrite: opening12.zeroWrite,
      errorCode: opening12.errorCode,
      centerlineShift: opening12.centerlineShift,
      suggestedFix: opening12.blockedEnds[0]?.suggestedFix ?? null,
    },
    opening13: {
      ok: opening13.ok,
      effectiveRun: opening13.effectiveRun,
      allNine: opening13.slices.every((s) => s.carriageway === 9),
    },
    longApproach: {
      ok: longApproach.ok,
      northWidths: northSequence(longApproach),
      southWidths: southSequence(longApproach),
    },
    shortApproachBlocked: blocked.blockedEnds,
    mirroredOuter: mirrored.outer,
    mirroredNorthWidths: northSequence(mirrored),
    mirroredSouthWidths: southSequence(mirrored),
    towerBridgeReference: {
      axisDegrees: TOWER_BRIDGE_SPEC.referenceGeometry.axisDegrees,
      note: '仅引用元数据作真实尺度对照，不直接套用固定小桥参数。',
    },
  };
}
