//! Very distant, navigation-only skyline from measured columns. The live
//! voxel window and the multi-span street meshes always take precedence.
import {
  measuredRoofs,
  UNKNOWN_ROOF,
  type Sheet,
  type SurfaceAtlas,
} from '../../client/src/world-browser/surface-atlas';
import { chunkKey } from '../../client/src/world-browser/coords';
import type { HorizonTile } from './horizon';

export type SkylineQuery = {
  center: readonly [number, number];
  radius: number; // Neighbor profile radius, in chunks.
  reach: number; // Visible outer radius, in blocks.
  budget: number; // Draw quads, including walls.
};
export type Panorama = {
  tile: HorizonTile;
  crossed: number;
  stride: number;
  blocked: number;
  sideFaces: number;
  highest: number;
  exhausted: boolean;
};
const partial = 1;
const stride = 8;
function pack(height: number, r: number, g: number, b: number) {
  if (height === UNKNOWN_ROOF) return 0;
  return (height + 2049) * 65536 + ((r >> 3) << 11) + ((g >> 2) << 5) + (b >> 3);
}
const y = (cell: number) => (cell >>> 16) - 2049;
const rgb = (cell: number) =>
  (((cell >> 11) & 31) << 19) | (((cell >> 5) & 63) << 10) | ((cell & 31) << 3);
function collapse(a: number, b: number, c: number, d: number) {
  if (!(a || b || c || d)) return 0;
  if (Math.min(a, b, c, d) <= partial) return partial;
  // A tall roof still reads as a landmark after aggregation. A missing
  // child forces subdivision instead of bridging across unloaded chunks.
  const h = Math.max(a, b, c, d) >>> 16;
  const avg = (mask: number) => (((a & mask) + (b & mask) + (c & mask) + (d & mask)) >>> 2) & mask;
  return h * 65536 + avg(0xf800) + avg(0x7e0) + avg(31);
}
function pyramid(sheet: Sheet, edited: ReadonlyMap<number, Int16Array>) {
  const base = new Uint32Array(64 * 64);
  const colors = sheet.colors,
    detail = sheet.detail;
  for (let i = 0; i < 1024; i++) {
    if (!sheet.has(i)) continue;
    const fixes = edited.get(i);
    for (let j = 0; j < 4; j++) {
      const h = fixes ? fixes[j] : sheet.roofs?.[i * 4 + j];
      if (h === undefined || h === UNKNOWN_ROOF) continue;
      const x = (i & 31) * 2 + (j & 1),
        z = (i >> 5) * 2 + (j >> 1);
      const index = detail ? 4 * (2 * z * 128 + 2 * x) : 4 * i;
      const pixels = detail ?? colors;
      base[z * 64 + x] = pack(h, pixels[index]!, pixels[index + 1]!, pixels[index + 2]!);
    }
  }
  const result = [base];
  for (let side = 64; side > 1; side >>= 1) {
    const parent = new Uint32Array((side * side) / 4),
      src = result[result.length - 1]!;
    for (let i = 0; i < parent.length; i++) {
      const j = 2 * (i % (side / 2)) + 2 * side * Math.floor(i / (side / 2));
      parent[i] = collapse(src[j]!, src[j + 1]!, src[j + side]!, src[j + side + 1]!);
    }
    result.push(parent);
  }
  return result;
}
function distance(p: readonly [number, number], x: number, z: number, size: number) {
  return Math.max(0, p[0] - x - size + 1, x - p[0], p[1] - z - size + 1, z - p[1]);
}
export function extentRadius(atlas: SurfaceAtlas, at: readonly [number, number]) {
  let reach = 32;
  for (const sheet of atlas.sheets.values()) {
    const [x, z] = sheet.origin;
    reach = Math.max(
      reach,
      Math.abs(x - at[0]),
      Math.abs(z - at[1]),
      Math.abs(x + 512 - at[0]),
      Math.abs(z + 512 - at[1]),
    );
  }
  return Math.min(32768, reach);
}
// Step this iterator in a small time slice. A newer view can discard it at
// any yield point. We only publish once the whole replacement is ready.
export function* skyline(atlas: SurfaceAtlas, query: SkylineQuery): Generator<void, Panorama> {
  const { radius, budget, center, reach } = query;
  const cx = Math.floor(center[0] / 16),
    cz = Math.floor(center[1] / 16);
  const layers = atlas.layers;
  const fixes = new Map<string, Map<number, Int16Array>>();
  for (const [x, z] of layers?.edits() ?? []) {
    const key = chunkKey(x >> 5, z >> 5);
    if (!fixes.has(key)) fixes.set(key, new Map());
    const tile = layers?.tile(x, z);
    // A stale pre-edit roof must not reappear after evicting the detailed tile.
    fixes
      .get(key)!
      .set(
        (x & 31) + (z & 31) * 32,
        tile ? measuredRoofs(tile.top) : new Int16Array(4).fill(UNKNOWN_ROOF),
      );
  }
  const sheets = [...atlas.sheets.values()]
    .filter((s) => s.roofs && distance(center, ...s.origin, 512) <= reach)
    .sort((a, b) => distance(center, ...a.origin, 512) - distance(center, ...b.origin, 512));
  const max = Math.max(0, Math.min(60000, Math.floor(budget)));
  const output = new Int32Array(max * 7);
  let count = 0,
    crossed = 0,
    blocked = 0,
    highest = UNKNOWN_ROOF,
    sideFaces = 0,
    exhausted = false;
  const scale = Math.min(
    6,
    Math.max(
      0,
      Math.ceil(
        Math.log2(
          Math.min(2 * reach, Math.sqrt(sheets.length) * 512) /
            stride /
            Math.sqrt(Math.max(1, max / 3)),
        ),
      ),
    ),
  );
  const cellWidth = stride * 2 ** scale;
  const push = (
    x: number,
    h: number,
    z: number,
    dir: number,
    u: number,
    v: number,
    color: number,
  ) => {
    if (count >= max) {
      exhausted = true;
      return;
    }
    let k = count++ * 7;
    for (const n of [x, h, z, dir, u, v, color]) output[k++] = n;
    if (dir !== 3) sideFaces++;
  };
  const height = (x: number, z: number) => {
    const key = chunkKey(Math.floor(x / 512), Math.floor(z / 512));
    const i = (Math.floor(x / 16) & 31) + (Math.floor(z / 16) & 31) * 32;
    const j = (Math.floor(x / 8) & 1) + 2 * (Math.floor(z / 8) & 1);
    const override = fixes.get(key)?.get(i);
    return override ? override[j] : atlas.sheets.get(key)?.roofs?.[i * 4 + j];
  };
  for (const s of sheets) {
    const [sx, sz] = s.origin;
    const p = pyramid(s, fixes.get(chunkKey(sx / 512, sz / 512)) ?? new Map());
    const visit = (x: number, z: number, l: number) => {
      if (exhausted) return;
      const size = stride * 2 ** l,
        xx = sx + x * size,
        zz = sz + z * size;
      const value = p[l]![x + z * (64 >> l)]!;
      if (!value || distance(center, xx, zz, size) > reach) return;
      const rx = (cx - radius) * 16,
        rz = (cz - radius) * 16,
        ax = (cx + radius + 1) * 16,
        az = (cz + radius + 1) * 16;
      if (xx >= rx && zz >= rz && xx + size <= ax && zz + size <= az) return;
      if (
        l &&
        (l > scale || value === partial || (xx < ax && zz < az && xx + size > rx && zz + size > rz))
      ) {
        for (let k = 0; k < 4; k++) visit(2 * x + (k & 1), 2 * z + (k >> 1), l - 1);
        return;
      }
      if (value === partial) return;
      if (count + 5 > max) {
        exhausted = true;
        return;
      }
      const h = y(value),
        tint = rgb(value);
      highest = Math.max(highest, h);
      push(xx, h, zz, 3, size, size, tint);
      crossed += (size * size) / 64;
      // Expose only the rise over a known neighbour. No skirts to an
      // invented sea level at the edge of the save or across a missing page.
      for (const dir of [0, 1, 4, 5]) {
        const east = dir === 1,
          south = dir === 5;
        const tx = dir === 0 ? xx - 1 : east ? xx + size : xx + size / 2;
        const tz = dir === 4 ? zz - 1 : south ? zz + size : zz + size / 2;
        const low = height(tx, tz);
        if (low === undefined || low === UNKNOWN_ROOF) {
          blocked++;
          continue;
        }
        if (low >= h) continue;
        push(
          xx + (east ? size - 1 : 0),
          low + 1,
          zz + (south ? size - 1 : 0),
          dir,
          dir < 2 ? h - low : size,
          dir < 2 ? size : h - low,
          tint,
        );
      }
    };
    visit(0, 0, 6);
    if (exhausted) break;
    yield;
  }
  return {
    tile: { x: 0, y: 0, z: 0, rgb: 0, faces: output.slice(0, count * 7) },
    crossed,
    stride: cellWidth,
    blocked,
    highest,
    sideFaces,
    exhausted,
  };
}
