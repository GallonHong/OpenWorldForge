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

  const blocked = planBridgeCrossSection(ROAD_SCENARIOS.short_approach_north.crossSection);
  const mirrored = planBridgeCrossSection(ROAD_SCENARIOS.mirrored_asymmetric.crossSection);

  return {
    ok:
      s03Ok &&
      cancelZeroWrite &&
      standard.ok &&
      standard.deckCells === contract.expected.deckCells &&
      standard.deckPages === contract.expected.deckPages &&
      !blocked.ok &&
      blocked.zeroWrite &&
      mirrored.ok &&
      mirrored.outer[0] === 3 &&
      mirrored.outer[2] === 1,
    s03Ok,
    cancelZeroWrite,
    presets: Object.keys(STYLE_PRESETS),
    standard: {
      outer: standard.outer,
      interior: standard.interior,
      centerlineShift: standard.centerlineShift,
      deckCells: standard.deckCells,
      deckPages: standard.deckPages,
    },
    shortApproachBlocked: blocked.blockedEnds,
    mirroredOuter: mirrored.outer,
    towerBridgeReference: {
      axisDegrees: TOWER_BRIDGE_SPEC.referenceGeometry.axisDegrees,
      note: '仅引用元数据作真实尺度对照，不直接套用固定小桥参数。',
    },
  };
}
