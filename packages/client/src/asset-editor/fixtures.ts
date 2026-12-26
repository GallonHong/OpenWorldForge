import contractSample from '../../../../contracts/smart-bridge.example.json' with { type: 'json' };
import { createSchematic, encodeSchematic } from '../archivox';
import type { SceneBlock } from '../archivox/scene';
import type { SmartMasterVersion, SmartPartAnnotation, SmartProvenance } from './types';

export const SMART_BRIDGE_CONTRACT_FIXTURE = contractSample;

/**
 * Local size matching `.agents/contracts/SMART-BRIDGE.md`:
 * X = -5..5 (11), Y = 60..72 (13), Z = -8..8 (17).
 * Placing at origin [-5, 60, -8] lands the bridge deck cleanly at X=-5..5, Y=68, Z=-8..8 (187 cells, 4 pages).
 */
export const HARBOR_BRIDGE_SIZE = { width: 11, height: 13, length: 17 } as const;
export const HARBOR_BRIDGE_ORIGIN: [number, number, number] = [-5, 60, -8];

export const HARBOR_BRIDGE_PROVENANCE: SmartProvenance = {
  kind: 'synthetic_fixture',
  sourceLabel: 'OpenWorldForge 自制海港小桥固定验收样本 (contracts/smart-bridge.example.json)',
  verifiedRealWorld: false,
  notes: [
    '仅作 P1-17–P1-20 共享固定坐标验收样本，不等同于伦敦塔桥真实尺度模型。',
    '桥面世界坐标 X=-5..5, Y=68, Z=-8..8，共 187 格，跨越 X=0、Z=0 四个 16 格页。',
  ],
};

/**
 * Real-world Tower Bridge reference provenance (metadata only, no external model binaries).
 * Matches `tools/arnis/upstream.mjs` & `docs/qa/P1-15-WINDOWS.md`.
 */
export const TOWER_BRIDGE_REFERENCE_PROVENANCE: SmartProvenance = {
  kind: 'tower_bridge_reference',
  sourceLabel: '伦敦塔桥对照元数据（Java Arnis 专用条目 vs 基岩 3DMR 122）',
  upstreamRepo: 'https://github.com/louis-e/arnis',
  upstreamCommit: '00ca325cf42482c992eb1d1af2af701b695987d3',
  license: 'Apache-2.0',
  osmWayId: 378541210,
  wikidata: 'Q83125',
  threeDmrId: 122,
  verifiedRealWorld: false,
  notes: [
    'Java 版使用 Arnis 内置塔桥建筑条目，基岩版使用 3DMR 122；尺寸、细节与许可各自独立。',
    '仓库不存放第三方模型文件；仅保留来源、版本、坐标系与未验证边界声明。',
  ],
};

export function createHarborBridgeParts(options?: { omitLamp?: boolean }): SmartPartAnnotation[] {
  const parts: SmartPartAnnotation[] = [
    {
      id: 'bridge-root',
      name: '海港小桥',
      role: 'other',
      min: { x: 0, y: 0, z: 0 },
      max: { x: 10, y: 12, z: 16 },
      manual: true,
      confidence: 'manual',
      confirmed: true,
      mutable: false,
    },
    {
      id: 'bridge-piers',
      name: '南北桥墩',
      parent: 'bridge-root',
      role: 'pier',
      min: { x: 0, y: 0, z: 0 },
      max: { x: 10, y: 7, z: 2 },
      boxes: [
        { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 7, z: 2 } },
        { min: { x: 0, y: 0, z: 14 }, max: { x: 10, y: 7, z: 16 } },
      ],
      manual: true,
      confidence: 'manual',
      confirmed: true,
      mutable: false,
      protectedVolume: true,
      note: '桥墩与基础受保护，换装或升级不可覆写',
    },
    {
      id: 'under-bridge-clearance',
      name: '桥下净空保留体积',
      parent: 'bridge-root',
      role: 'protected',
      min: { x: 0, y: 1, z: 3 },
      max: { x: 10, y: 7, z: 13 },
      manual: true,
      confidence: 'manual',
      confirmed: true,
      mutable: false,
      protectedVolume: true,
      note: 'Y=61..67 保留 7 格水上净空，禁止路床填土',
    },
    {
      id: 'bridge-deck-road',
      name: '桥面道路区域',
      parent: 'bridge-root',
      role: 'road',
      min: { x: 0, y: 8, z: 0 },
      max: { x: 10, y: 8, z: 16 },
      manual: true,
      confidence: 'manual',
      confirmed: true,
      mutable: true,
      materialSlot: 'road_surface',
      note: '11×17=187 格桥面，允许随道路或母版版本升级',
    },
    {
      id: 'tower-north',
      name: '北主塔主体',
      parent: 'bridge-root',
      role: 'tower',
      min: { x: 1, y: 9, z: 1 },
      max: { x: 2, y: 10, z: 2 },
      manual: true,
      confidence: 'manual',
      confirmed: true,
      mutable: false,
    },
    {
      id: 'tower-roof',
      name: '北塔塔顶屋顶',
      parent: 'tower-north',
      role: 'roof',
      min: { x: 1, y: 11, z: 1 },
      max: { x: 2, y: 12, z: 2 },
      manual: true,
      confidence: 'manual',
      confirmed: true,
      mutable: true,
      materialSlot: 'tower_roof',
    },
  ];

  if (!options?.omitLamp) {
    parts.push({
      id: 'lamp-north',
      name: '北侧路灯',
      parent: 'bridge-root',
      role: 'lamp',
      min: { x: 0, y: 9, z: 4 },
      max: { x: 0, y: 10, z: 4 },
      manual: true,
      confidence: 'manual',
      confirmed: true,
      mutable: true,
      materialSlot: 'street_lamp',
    });
  }

  return parts;
}

export function buildHarborBridgeBlocks(version: 1 | 2): SceneBlock[] {
  const blocks: SceneBlock[] = [];
  const deckBlock = version === 1 ? 'minecraft:stone_bricks' : 'minecraft:polished_andesite';
  const roofBlock = version === 1 ? 'minecraft:deepslate_tiles' : 'minecraft:oxidized_copper';
  const lampHead = version === 1 ? 'minecraft:lantern' : 'minecraft:sea_lantern';

  // Bridge piers at Z=0..2 and Z=14..16, Y=0..7 (world Y=60..67).
  for (const z of [0, 1, 2, 14, 15, 16]) {
    for (let y = 0; y <= 7; y++) {
      for (const x of [0, 10]) {
        blocks.push({ x, y, z, state: 'minecraft:cobblestone' });
      }
    }
  }

  // Full 11x17 = 187 deck cells at Y=8 (world Y=68).
  for (let z = 0; z <= 16; z++) {
    for (let x = 0; x <= 10; x++) {
      blocks.push({ x, y: 8, z, state: deckBlock });
    }
  }

  // North tower body at X=1..2, Y=9..10, Z=1..2.
  for (let y = 9; y <= 10; y++) {
    for (let x = 1; x <= 2; x++) {
      for (let z = 1; z <= 2; z++) {
        blocks.push({ x, y, z, state: 'minecraft:stone_bricks' });
      }
    }
  }

  // North tower roof at X=1..2, Y=11..12, Z=1..2.
  for (let y = 11; y <= 12; y++) {
    for (let x = 1; x <= 2; x++) {
      for (let z = 1; z <= 2; z++) {
        blocks.push({ x, y, z, state: roofBlock });
      }
    }
  }

  // North street lamp at X=0, Y=9..10, Z=4.
  blocks.push({ x: 0, y: 9, z: 4, state: 'minecraft:iron_bars' });
  blocks.push({ x: 0, y: 10, z: 4, state: lampHead });

  return blocks;
}

export async function encodeHarborBridgeSchem(version: 1 | 2): Promise<Uint8Array> {
  const doc = createSchematic(HARBOR_BRIDGE_SIZE, 3465);
  return encodeSchematic(doc, buildHarborBridgeBlocks(version));
}

export function buildHarborBridgeMaster(
  version: 1 | 2,
  options?: { omitLamp?: boolean; assetId?: string; createdAt?: number },
): SmartMasterVersion {
  return {
    schema: 1,
    assetId: options?.assetId ?? contractSample.assetId,
    version,
    name: version === 1 ? '海港小桥 v1（石砖基线）' : '海港小桥 v2（现代安山岩）',
    size: [HARBOR_BRIDGE_SIZE.width, HARBOR_BRIDGE_SIZE.height, HARBOR_BRIDGE_SIZE.length],
    originOffset: [0, 0, 0],
    parts: createHarborBridgeParts({ omitLamp: options?.omitLamp }),
    blocks: buildHarborBridgeBlocks(version),
    provenance: HARBOR_BRIDGE_PROVENANCE,
    createdAt: options?.createdAt ?? 1735689600000 + version * 1000,
  };
}
