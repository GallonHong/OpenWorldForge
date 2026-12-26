// Shared contract fixtures and offline scenarios for P1-18 S03 and S04 (road portion).
import smartBridgeContract from '../../../../contracts/smart-bridge.example.json' with { type: 'json' };
import { INCOMPLETE_MATERIAL_PRESET } from './presets';
import { presetRoles } from './resolver';
import type { CrossSectionInput, StyleLayerStack, StylePresetId } from './types';

export const SMART_BRIDGE_ROAD_FIXTURE = smartBridgeContract;

export type RoadScenarioId =
  | 's03_harbor_to_modern'
  | 's04_standard_13_to_11'
  | 'opening_12_half_block_shift'
  | 'opening_13_passthrough'
  | 'long_approach_12'
  | 'asymmetric_1_9_3'
  | 'short_approach_north'
  | 'mirrored_asymmetric'
  | 'dual_end_conflict'
  | 'missing_material';

export interface RoadScenarioSpec {
  readonly id: RoadScenarioId;
  readonly label: string;
  readonly description: string;
  readonly layers: StyleLayerStack;
  readonly switchPreset?: StylePresetId;
  readonly crossSection: CrossSectionInput;
  readonly missingMaterialDemo?: boolean;
}

export function createS03BaseLayers(): StyleLayerStack {
  return {
    master: presetRoles('victorian_harbor'),
    world: presetRoles('victorian_harbor'),
    road: presetRoles('victorian_harbor'),
    // Contract: instance explicitly chooses `none` for lane marking, lamp stays locked to gas lantern.
    instance: { lane_marking: 'none' },
    locked: { lamp: 'minecraft:lantern[hanging=false]' },
  };
}

const BASE_CROSS_SECTION: CrossSectionInput = {
  leftSidewalk: SMART_BRIDGE_ROAD_FIXTURE.road.left,
  carriageway: SMART_BRIDGE_ROAD_FIXTURE.road.carriageway,
  rightSidewalk: SMART_BRIDGE_ROAD_FIXTURE.road.right,
  minCarriageway: SMART_BRIDGE_ROAD_FIXTURE.road.minCarriageway,
  minSidewalk: 2,
  openingWidth: SMART_BRIDGE_ROAD_FIXTURE.road.opening,
  requiredApproach: SMART_BRIDGE_ROAD_FIXTURE.road.approach,
  northApproach: 8,
  southApproach: 8,
  mirrored: false,
  travelAxis: '+Z',
  northStyle: 'victorian_harbor',
  southStyle: 'victorian_harbor',
  conflictMode: 'transition',
  deckMin: SMART_BRIDGE_ROAD_FIXTURE.deck.min as [number, number, number],
  deckMax: SMART_BRIDGE_ROAD_FIXTURE.deck.max as [number, number, number],
};

export const ROAD_SCENARIOS: Readonly<Record<RoadScenarioId, RoadScenarioSpec>> = Object.freeze({
  s03_harbor_to_modern: {
    id: 's03_harbor_to_modern',
    label: 'S03 · 港区切现代（锁灯 + 无标线）',
    description: '将道路层从维多利亚港区切换到现代预设，煤气灯维持锁定，实例标线维持显式无。',
    layers: createS03BaseLayers(),
    switchPreset: 'modern',
    crossSection: BASE_CROSS_SECTION,
  },
  s04_standard_13_to_11: {
    id: 's04_standard_13_to_11',
    label: 'S04 · 标准 13→11→13 收窄',
    description: '两端 2+9+2，桥洞净宽 11 格收敛为 2+7+2，中心线不偏移，单端引道 8 格。',
    layers: createS03BaseLayers(),
    crossSection: BASE_CROSS_SECTION,
  },
  opening_12_half_block_shift: {
    id: 'opening_12_half_block_shift',
    label: '奇偶差阻断（13→12 半格偏移）',
    description:
      '外宽 13 对净宽 12 差 1 格，无法整格对称居中，返回 half_block_shift 并提示改为 11 或 13。',
    layers: createS03BaseLayers(),
    crossSection: {
      ...BASE_CROSS_SECTION,
      openingWidth: 12,
    },
  },
  opening_13_passthrough: {
    id: 'opening_13_passthrough',
    label: '直通无收窄（13→13）',
    description: '净宽等于外宽时无需收窄（effectiveRun=0），短引道也保持全宽通行。',
    layers: createS03BaseLayers(),
    crossSection: {
      ...BASE_CROSS_SECTION,
      openingWidth: 13,
      northApproach: 2,
      southApproach: 2,
    },
  },
  long_approach_12: {
    id: 'long_approach_12',
    label: '长引道（北 12 / 南 12）',
    description: '过渡段仅占近桥 8 格（7·7·7·9·9·9·9·9），远端 4 格保持外宽 9。',
    layers: createS03BaseLayers(),
    crossSection: {
      ...BASE_CROSS_SECTION,
      northApproach: 12,
      southApproach: 12,
    },
  },
  asymmetric_1_9_3: {
    id: 'asymmetric_1_9_3',
    label: '非对称人行道（左 1 + 车 9 + 右 3）',
    description: '保留两侧非对称步道宽度 1 和 3，仅收缩车行道，禁止吞掉窄侧人行道。',
    layers: createS03BaseLayers(),
    crossSection: {
      ...BASE_CROSS_SECTION,
      leftSidewalk: 1,
      rightSidewalk: 3,
      minSidewalk: 1,
    },
  },
  short_approach_north: {
    id: 'short_approach_north',
    label: '短引道阻断（北 4 / 南 8）',
    description: '北端引道仅 4 格，低于 8 格要求，整笔拒绝（零写入）并定位 north 受阻端差额 4 格。',
    layers: createS03BaseLayers(),
    crossSection: {
      ...BASE_CROSS_SECTION,
      northApproach: 4,
      southApproach: 8,
    },
  },
  mirrored_asymmetric: {
    id: 'mirrored_asymmetric',
    label: '镜像非对称桥（1+9+3 → 3+9+1）',
    description: '镜像后左右人行道与南北引道长度精确互换。',
    layers: createS03BaseLayers(),
    crossSection: {
      ...BASE_CROSS_SECTION,
      leftSidewalk: 1,
      rightSidewalk: 3,
      minSidewalk: 1,
      northApproach: 10,
      southApproach: 8,
      mirrored: true,
    },
  },
  dual_end_conflict: {
    id: 'dual_end_conflict',
    label: '两端风格冲突（北港区 / 南现代）',
    description: '检测两端风格不一致，支持渐变过渡、跟随北端或跟随南端。',
    layers: createS03BaseLayers(),
    crossSection: {
      ...BASE_CROSS_SECTION,
      northStyle: 'victorian_harbor',
      southStyle: 'modern',
      conflictMode: 'transition',
    },
  },
  missing_material: {
    id: 'missing_material',
    label: '材料缺失诊断（缺 sidewalk / parapet）',
    description: '模拟缺料预设，定位缺失用途并保留其它有效字段。',
    layers: {
      road: presetRoles(INCOMPLETE_MATERIAL_PRESET),
    },
    crossSection: BASE_CROSS_SECTION,
    missingMaterialDemo: true,
  },
});
