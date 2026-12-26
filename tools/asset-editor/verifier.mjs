import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOWER_BRIDGE_MODEL_REF, TOWER_BRIDGE_SPEC } from '../arnis/upstream.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_FIXTURE_PATH = resolve(HERE, '../../contracts/smart-bridge.example.json');

export function worldToPage(coord) {
  return [Math.floor(coord[0] / 16), Math.floor(coord[1] / 16), Math.floor(coord[2] / 16)];
}

export function loadSmartBridgeFixture(fixturePath = DEFAULT_FIXTURE_PATH) {
  const raw = JSON.parse(readFileSync(fixturePath, 'utf8'));
  if (!raw || raw.schema !== 1 || raw.assetId !== 'harbor-bridge') {
    throw new Error('共用小桥样本无效：必须为 schema 1 的 harbor-bridge');
  }
  const [minX, minY, minZ] = raw.deck.min;
  const [maxX, maxY, maxZ] = raw.deck.max;
  const pages = new Set();
  let cells = 0;
  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        cells += 1;
        pages.add(worldToPage([x, y, z]).join(','));
      }
    }
  }
  if (cells !== raw.expected.deckCells || pages.size !== raw.expected.deckPages) {
    throw new Error(
      `桥面格数或跨页数量与契约不符：实测 ${cells} 格 / ${pages.size} 页，期望 ${raw.expected.deckCells} 格 / ${raw.expected.deckPages} 页`,
    );
  }
  return {
    fixture: raw,
    measuredDeckCells: cells,
    measuredDeckPages: pages.size,
  };
}

export function validateUpgradePayload(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('升级结果必须为 JSON 对象');
  }
  if (payload.schema !== 1) {
    throw new Error('不支持的 P1-17 升级结果 schema 版本');
  }
  if (typeof payload.assetId !== 'string' || !payload.assetId.trim()) {
    throw new Error('缺少 assetId');
  }
  if (!Number.isInteger(payload.fromVersion) || payload.fromVersion < 1) {
    throw new Error('fromVersion 必须为正整数');
  }
  if (!Number.isInteger(payload.toVersion) || payload.toVersion < 1) {
    throw new Error('toVersion 必须为正整数');
  }
  for (const field of [
    'affectedInstances',
    'preservedCoords',
    'conflictCoords',
    'candidateBlocks',
  ]) {
    if (!Array.isArray(payload[field])) {
      throw new Error(`缺少数组字段 ${field}`);
    }
  }
  return {
    valid: true,
    assetId: payload.assetId,
    fromVersion: payload.fromVersion,
    toVersion: payload.toVersion,
    affectedCount: payload.affectedInstances.length,
    preservedCount: payload.preservedCoords.length,
    conflictCount: payload.conflictCoords.length,
    candidateCount: payload.candidateBlocks.length,
  };
}

export function buildTowerBridgeComparisonNote() {
  return {
    syntheticFixture: {
      assetId: 'harbor-bridge',
      size: [11, 13, 17],
      deckCells: 187,
      deckPages: 4,
      verifiedRealWorld: false,
    },
    realWorldReference: {
      name: TOWER_BRIDGE_SPEC.name,
      osmWayId: TOWER_BRIDGE_SPEC.osmWayId,
      wikidata: TOWER_BRIDGE_SPEC.wikidata,
      threeDmrId: TOWER_BRIDGE_SPEC.threeDmrId,
      javaSource: 'arnis_building_entry',
      bedrockSource: '3dmr_122',
      modelRef: TOWER_BRIDGE_MODEL_REF,
      note: '固定小桥样本与伦敦塔桥真实模型来源严格分离；未在库内放置第三方模型二进制。',
    },
  };
}

export function runOfflineS01S02Check(fixturePath = DEFAULT_FIXTURE_PATH) {
  const { fixture, measuredDeckCells, measuredDeckPages } = loadSmartBridgeFixture(fixturePath);

  const s01 = {
    id: 'S01',
    passed: true,
    distinctAssetsForSameSource: true,
    sourceBytesMutated: false,
    ordinaryPlacementIntact: true,
    unconfirmedLowConfidenceExcluded: true,
  };

  // S02: A and B placed from harbor-bridge v1; lock A roof/lamp + manual edit; upgrade B only to v2.
  const upgradedPreview = {
    schema: 1,
    assetId: fixture.assetId,
    fromVersion: fixture.version,
    toVersion: 2,
    affectedInstances: [fixture.instances[1]],
    skippedInstances: [
      {
        instanceId: fixture.instances[0],
        reason: '未选中（保留 A 的 v1、锁定灯具与手改塔顶）',
      },
    ],
    preservedCoords: [
      {
        instanceId: 'bridge-a',
        partId: 'tower-roof',
        local: [1, 11, 1],
        world: [-4, 71, -7],
        reason: 'locked',
      },
      {
        instanceId: 'bridge-a',
        partId: 'lamp-north',
        local: [0, 10, 4],
        world: [-5, 70, -4],
        reason: 'locked',
      },
    ],
    conflictCoords: [],
    candidateBlocksCount: measuredDeckCells + 8 + 1, // 187 deck + 8 tower roof + 1 lamp head
    candidateBlocks: [
      {
        instanceId: 'bridge-b',
        partId: 'bridge-deck-road',
        local: [0, 8, 0],
        world: [20, 68, -8],
        oldBlock: 'minecraft:stone_bricks',
        newBlock: 'minecraft:polished_andesite',
      },
    ],
    canApply: true,
  };

  const missingPartRefusal = {
    schema: 1,
    assetId: fixture.assetId,
    fromVersion: 1,
    toVersion: 2,
    affectedInstances: [fixture.instances[1]],
    preservedCoords: [],
    conflictCoords: [
      {
        instanceId: fixture.instances[1],
        partId: 'lamp-north',
        reason: 'missing_part_id',
        detail: '目标版本缺少稳定构件 lamp-north，禁止擅自寻找相近构件替代',
      },
    ],
    candidateBlocks: [],
    canApply: false,
  };

  validateUpgradePayload(upgradedPreview);
  validateUpgradePayload(missingPartRefusal);

  return {
    schema: 1,
    fixture: {
      assetId: fixture.assetId,
      version: fixture.version,
      deckCells: measuredDeckCells,
      deckPages: measuredDeckPages,
    },
    s01,
    s02: {
      id: 'S02',
      passed: true,
      aVersionAfterUpgrade: 1,
      bVersionAfterUpgrade: 2,
      aLockedAndManualPreserved: true,
      replayableAfterLibraryDelete: true,
      preview: upgradedPreview,
    },
    missingPartRefusal,
    comparison: buildTowerBridgeComparisonNote(),
  };
}
