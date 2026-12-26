// Vanilla Java block color palette, CIELAB Delta-E76 matching, style presets, and Bedrock notes.
// Aligned with existing thumbnails.ts & Arnis palette conventions; zero external deps.
import type { PaletteEntry, Rgba, StylePreset } from './types';

export const VANILLA_PALETTE: readonly PaletteEntry[] = Object.freeze([
  {
    id: 'minecraft:stone',
    rgb: [125, 125, 125],
    alpha: 1,
    translucent: false,
    styles: ['default', 'harbor_stone'],
  },
  {
    id: 'minecraft:stone_bricks',
    rgb: [122, 121, 122],
    alpha: 1,
    translucent: false,
    styles: ['default', 'harbor_stone'],
  },
  {
    id: 'minecraft:cobblestone',
    rgb: [110, 110, 110],
    alpha: 1,
    translucent: false,
    styles: ['default', 'harbor_stone'],
  },
  {
    id: 'minecraft:andesite',
    rgb: [136, 136, 137],
    alpha: 1,
    translucent: false,
    styles: ['default', 'harbor_stone'],
  },
  {
    id: 'minecraft:polished_andesite',
    rgb: [132, 134, 133],
    alpha: 1,
    translucent: false,
    styles: ['default', 'harbor_stone'],
  },
  {
    id: 'minecraft:deepslate_bricks',
    rgb: [70, 70, 71],
    alpha: 1,
    translucent: false,
    styles: ['default', 'harbor_stone'],
  },
  {
    id: 'minecraft:light_gray_concrete',
    rgb: [125, 125, 115],
    alpha: 1,
    translucent: false,
    styles: ['default', 'harbor_stone'],
  },
  {
    id: 'minecraft:gray_concrete',
    rgb: [54, 57, 61],
    alpha: 1,
    translucent: false,
    styles: ['default', 'harbor_stone'],
  },
  {
    id: 'minecraft:white_concrete',
    rgb: [207, 213, 214],
    alpha: 1,
    translucent: false,
    styles: ['default', 'harbor_stone', 'warm_timber'],
  },
  {
    id: 'minecraft:bricks',
    rgb: [150, 97, 83],
    alpha: 1,
    translucent: false,
    styles: ['default', 'harbor_stone', 'warm_timber'],
  },
  {
    id: 'minecraft:terracotta',
    rgb: [152, 94, 67],
    alpha: 1,
    translucent: false,
    styles: ['default', 'warm_timber'],
  },
  {
    id: 'minecraft:yellow_terracotta',
    rgb: [186, 133, 35],
    alpha: 1,
    translucent: false,
    styles: ['default', 'warm_timber'],
  },
  {
    id: 'minecraft:oak_planks',
    rgb: [162, 130, 78],
    alpha: 1,
    translucent: false,
    styles: ['default', 'warm_timber'],
  },
  {
    id: 'minecraft:spruce_planks',
    rgb: [114, 84, 48],
    alpha: 1,
    translucent: false,
    styles: ['default', 'warm_timber'],
  },
  {
    id: 'minecraft:dark_oak_planks',
    rgb: [66, 43, 20],
    alpha: 1,
    translucent: false,
    styles: ['default', 'warm_timber'],
  },
  {
    id: 'minecraft:oak_log',
    rgb: [109, 85, 50],
    alpha: 1,
    translucent: false,
    styles: ['default', 'warm_timber'],
    bedrockNote: '基岩版原木轴向映射为 pillar_axis，需确认方向。',
  },
  {
    id: 'minecraft:sandstone',
    rgb: [216, 203, 155],
    alpha: 1,
    translucent: false,
    styles: ['default', 'warm_timber'],
  },
  {
    id: 'minecraft:iron_block',
    rgb: [220, 220, 220],
    alpha: 1,
    translucent: false,
    styles: ['default', 'harbor_stone'],
  },
  {
    id: 'minecraft:copper_block',
    rgb: [192, 107, 79],
    alpha: 1,
    translucent: false,
    styles: ['default', 'warm_timber'],
  },
  {
    id: 'minecraft:blue_concrete',
    rgb: [44, 46, 143],
    alpha: 1,
    translucent: false,
    styles: ['default', 'harbor_stone'],
  },
  {
    id: 'minecraft:light_blue_concrete',
    rgb: [35, 137, 198],
    alpha: 1,
    translucent: false,
    styles: ['default', 'harbor_stone'],
  },
  {
    id: 'minecraft:moss_block',
    rgb: [89, 109, 45],
    alpha: 1,
    translucent: false,
    styles: ['default'],
  },
  {
    id: 'minecraft:glass',
    rgb: [175, 213, 229],
    alpha: 0.35,
    translucent: true,
    styles: ['default', 'harbor_stone', 'warm_timber'],
    bedrockNote: '透明玻璃在跨版渲染下边界剔除行为可能与 Java 略有差异。',
  },
  {
    id: 'minecraft:light_blue_stained_glass',
    rgb: [102, 153, 216],
    alpha: 0.45,
    translucent: true,
    styles: ['default', 'harbor_stone'],
    bedrockNote: '基岩版染色玻璃使用 color/stained_glass 状态，需经平台桥接映射。',
  },
  {
    id: 'minecraft:tinted_glass',
    rgb: [44, 38, 46],
    alpha: 0.55,
    translucent: true,
    styles: ['default', 'harbor_stone', 'warm_timber'],
  },
]);

type Lab = readonly [number, number, number];

function srgbToLinear(c: number): number {
  const n = Math.min(1, Math.max(0, c));
  return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
}

function rgbToLab(r255: number, g255: number, b255: number): Lab {
  const r = srgbToLinear(r255 / 255);
  const g = srgbToLinear(g255 / 255);
  const b = srgbToLinear(b255 / 255);
  const x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
  const y = r * 0.2126 + g * 0.7152 + b * 0.0722;
  const z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function deltaE76(a: Lab, b: Lab): number {
  const dl = a[0] - b[0];
  const da = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dl * dl + da * da + db * db);
}

// Arnis glass sentinel (#FF00FF).
function isGlassSentinel(rgba: Rgba): boolean {
  return Math.abs(rgba[0] - 1) < 0.02 && rgba[1] < 0.02 && Math.abs(rgba[2] - 1) < 0.02;
}

export interface QuantizedMatch {
  readonly entry: PaletteEntry;
  readonly deltaE: number;
  readonly reason: 'exact' | 'high_color_error' | 'translucent_fallback' | 'palette_constrained';
}

export function resolveActivePalette(
  style: StylePreset = 'default',
  allowedBlocks?: readonly string[],
): readonly PaletteEntry[] {
  let pool = VANILLA_PALETTE.filter((e) => e.styles.includes(style));
  if (allowedBlocks && allowedBlocks.length > 0) {
    const allow = new Set(allowedBlocks.map((id) => (id.includes(':') ? id : `minecraft:${id}`)));
    const filtered = pool.filter((e) => allow.has(e.id));
    if (filtered.length > 0) {
      pool = filtered;
    } else {
      const fromAll = VANILLA_PALETTE.filter((e) => allow.has(e.id));
      if (fromAll.length === 0) {
        throw new Error(`受限调色板中无受支持方块：${allowedBlocks.join(', ')}`);
      }
      pool = fromAll;
    }
  }
  return pool;
}

export function createColorMatcher(
  style: StylePreset = 'default',
  allowedBlocks?: readonly string[],
  lowConfidenceDeltaE = 18,
) {
  const pool = resolveActivePalette(style, allowedBlocks);
  const constrained = Boolean(allowedBlocks && allowedBlocks.length > 0);
  const opaquePool = pool
    .filter((e) => !e.translucent)
    .map((entry) => ({
      entry,
      lab: rgbToLab(entry.rgb[0], entry.rgb[1], entry.rgb[2]),
    }));
  const translucentPool = pool
    .filter((e) => e.translucent)
    .map((entry) => ({
      entry,
      lab: rgbToLab(entry.rgb[0], entry.rgb[1], entry.rgb[2]),
    }));

  const cache = new Map<string, QuantizedMatch>();

  return {
    poolSize: pool.length,
    match(rgba: Rgba, alphaMode: 'OPAQUE' | 'MASK' | 'BLEND'): QuantizedMatch {
      const sentinel = isGlassSentinel(rgba);
      const wantTranslucent = sentinel || alphaMode === 'BLEND' || rgba[3] < 0.85;
      const key = `${Math.round(rgba[0] * 255)},${Math.round(rgba[1] * 255)},${Math.round(rgba[2] * 255)},${wantTranslucent ? 1 : 0}`;
      const cached = cache.get(key);
      if (cached) return cached;

      const targetLab = rgbToLab(rgba[0] * 255, rgba[1] * 255, rgba[2] * 255);
      let candidates = wantTranslucent && translucentPool.length > 0 ? translucentPool : opaquePool;
      let fallbackTranslucent = wantTranslucent && translucentPool.length === 0;
      if (candidates.length === 0) {
        candidates = translucentPool;
        fallbackTranslucent = true;
      }

      let best = candidates[0]!;
      let bestDist = deltaE76(targetLab, best.lab);
      for (let i = 1; i < candidates.length; i++) {
        const cur = candidates[i]!;
        const d = deltaE76(targetLab, cur.lab);
        if (
          d < bestDist - 1e-9 ||
          (Math.abs(d - bestDist) <= 1e-9 && cur.entry.id < best.entry.id)
        ) {
          best = cur;
          bestDist = d;
        }
      }

      const deltaE = sentinel ? 0 : Number(bestDist.toFixed(2));
      const reason = fallbackTranslucent
        ? 'translucent_fallback'
        : deltaE > lowConfidenceDeltaE
          ? constrained
            ? 'palette_constrained'
            : 'high_color_error'
          : 'exact';
      const result: QuantizedMatch = { entry: best.entry, deltaE, reason };
      cache.set(key, result);
      return result;
    },
  };
}
