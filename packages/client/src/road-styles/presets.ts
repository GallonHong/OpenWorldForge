// Three provenance-tracked offline block-role presets for P1-18.
// Uses vanilla Minecraft Java block states and OpenWorldForge contract fixtures only.
import type { MaterialRole, StylePreset, StylePresetId } from './types';

export const ROLE_LABELS: Readonly<Record<MaterialRole, string>> = Object.freeze({
  road_surface: '路面',
  sidewalk: '人行道',
  curb: '路缘',
  lane_marking: '标线',
  lamp: '灯具',
  parapet: '护栏',
  roadbed: '引道路床',
});

export const STYLE_PRESETS: Readonly<Record<StylePresetId, StylePreset>> = Object.freeze({
  victorian_harbor: Object.freeze({
    id: 'victorian_harbor',
    name: '维多利亚港区',
    provenance: Object.freeze({
      source: 'OpenWorldForge SMART-BRIDGE.md v1 / Vanilla Minecraft Java 1.20.1',
      license: 'MIT (preset metadata); vanilla block IDs are data identifiers only',
      description: '石砖路面、安山岩步道与煤气灯风格，对应契约默认港区样本。',
      notes: '不复制任何外部贴图、模型或游戏存档文件。',
    }),
    roles: Object.freeze({
      road_surface: 'minecraft:stone_bricks',
      sidewalk: 'minecraft:polished_andesite',
      curb: 'minecraft:andesite',
      lane_marking: 'minecraft:light_gray_concrete',
      lamp: 'minecraft:lantern[hanging=false]',
      parapet: 'minecraft:stone_brick_wall',
      roadbed: 'minecraft:cobblestone',
    }),
  }),
  modern: Object.freeze({
    id: 'modern',
    name: '现代',
    provenance: Object.freeze({
      source: 'OpenWorldForge PRD 006 S03 / Vanilla Minecraft Java 1.20.1',
      license: 'MIT (preset metadata); vanilla block IDs are data identifiers only',
      description: '深灰混凝土路面、平滑石人行道与白线标线，适合现代跨河道路。',
      notes: '桥面标线可显式覆写为 none 而不影响灯具锁定。',
    }),
    roles: Object.freeze({
      road_surface: 'minecraft:gray_concrete',
      sidewalk: 'minecraft:smooth_stone',
      curb: 'minecraft:polished_diorite',
      lane_marking: 'minecraft:white_concrete',
      lamp: 'minecraft:sea_lantern',
      parapet: 'minecraft:iron_bars',
      roadbed: 'minecraft:stone',
    }),
  }),
  steampunk: Object.freeze({
    id: 'steampunk',
    name: '蒸汽朋克',
    provenance: Object.freeze({
      source: 'OpenWorldForge P1-18 preset catalog / Vanilla Minecraft Java 1.20.1',
      license: 'MIT (preset metadata); vanilla block IDs are data identifiers only',
      description: '深板岩砖、风化切制铜步道与魂火灯笼构成的重工业港区预设。',
      notes: '铜块老化状态在游戏内可能随随机刻变化，实机导出时须核对 waxed_ 变体。',
    }),
    roles: Object.freeze({
      road_surface: 'minecraft:deepslate_bricks',
      sidewalk: 'minecraft:exposed_cut_copper',
      curb: 'minecraft:copper_block',
      lane_marking: 'minecraft:gold_block',
      lamp: 'minecraft:soul_lantern[hanging=false]',
      parapet: 'minecraft:chain',
      roadbed: 'minecraft:deepslate',
    }),
  }),
});

export const STYLE_PRESET_OPTIONS: Readonly<Record<StylePresetId, string>> = Object.freeze({
  victorian_harbor: STYLE_PRESETS.victorian_harbor.name,
  modern: STYLE_PRESETS.modern.name,
  steampunk: STYLE_PRESETS.steampunk.name,
});

/**
 * Incomplete preset copy used solely to test missing-material diagnostics.
 */
export const INCOMPLETE_MATERIAL_PRESET: StylePreset = Object.freeze({
  id: 'modern',
  name: '现代（缺料样本）',
  provenance: Object.freeze({
    source: 'OpenWorldForge P1-18 offline diagnostic fixture',
    license: 'MIT',
    description: '刻意缺少 sidewalk 与 parapet，用于验证缺料告警且不污染无关用途。',
    notes: '仅用于测试诊断。',
  }),
  roles: Object.freeze({
    road_surface: 'minecraft:gray_concrete',
    curb: 'minecraft:polished_diorite',
    lane_marking: 'minecraft:white_concrete',
    lamp: 'minecraft:sea_lantern',
    roadbed: 'minecraft:stone',
  }),
});
