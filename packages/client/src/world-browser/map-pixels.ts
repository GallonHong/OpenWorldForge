import type { FineTile } from './world-profile';

// Neutral fallbacks when a pack is absent. Concrete lane markings should remain
// distinguishable from road surfaces at intermediate levels, too.
const dyes: Record<string, number> = {
  white: 0xe6e6df,
  light_gray: 0xa0a09a,
  gray: 0x53575b,
  black: 0x25282b,
  brown: 0x7e5435,
  red: 0xb64037,
  orange: 0xe87929,
  yellow: 0xf0c93d,
  lime: 0x89bd40,
  green: 0x597b32,
  cyan: 0x279293,
  light_blue: 0x60afd5,
  blue: 0x3f529b,
  purple: 0x784aa0,
  magenta: 0xb252a6,
  pink: 0xe998b5,
};
export function mapColor(id: string, fallback: (id: string) => number): number {
  const n = id.slice(id.indexOf(':') + 1);
  const dye =
    /^([a-z_]+?)_(?:concrete(?:_powder)?|wool|carpet|stained_glass(?:_pane)?|terracotta)$/.exec(
      n,
    )?.[1];
  if (dye && Object.hasOwn(dyes, dye)) return dyes[dye]!;
  if (/^(flowing_)?water$/.test(n)) return 0x397db1;
  if (n === 'grass_block' || n === 'grass') return 0x7ea65b;
  if (/(?:spruce|dark_oak)_leaves/.test(n)) return 0x35573e;
  if (/(?:birch|azalea)_leaves/.test(n)) return 0x6a924a;
  if (n.includes('leaves')) return 0x4e7c40;
  if (/^(dirt_path|grass_path)$/.test(n)) return 0xb19864;
  if (
    n.includes('bricks') &&
    !n.includes('stone') &&
    !n.includes('deepslate') &&
    !n.includes('quartz') &&
    !n.includes('mud')
  )
    return 0x9e5546;
  if (n.includes('stone_brick')) return 0x838482;
  if (n.includes('gravel')) return 0x918a86;
  if (n.includes('deepslate')) return 0x4a5058;
  if (n === 'stone' || n === 'smooth_stone') return 0x919391;
  if (n.includes('sand') && !n.includes('soul')) return 0xd9c796;
  return fallback(id);
}
export function mapPixels(tile: FineTile, colors: Uint32Array, scale: 1 | 4 | 8) {
  const side = 16 * scale;
  const data = new Uint8ClampedArray(side * side * 4);
  for (let i = 0; i < 256; i++) {
    const tint = colors[i]!,
      surface = tile.rgb[i]!,
      texture = scale === 1 ? undefined : tile.textures?.[i];
    const sum = (n: number) => (n >> 16) + ((n >> 8) & 255) + (n & 255);
    const light = texture ? sum(tint) / Math.max(1, sum(surface)) : 1;
    const base = (i >> 4) * scale * side + (i & 15) * scale;
    for (let z = 0; z < scale; z++)
      for (let x = 0; x < scale; x++) {
        const color = texture?.[(z * 8 + x) * (8 / scale)] ?? tint;
        const out = 4 * (base + z * side + x);
        data[out] = (color >> 16) * light;
        data[out + 1] = ((color >> 8) & 255) * light;
        data[out + 2] = (color & 255) * light;
        data[out + 3] = 255;
      }
  }
  return data;
}
