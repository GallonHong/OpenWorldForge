import type { BrowserTile } from './desktop';
import { AIR } from './surface-atlas';

export type Bounds = readonly [readonly number[], readonly number[]];
export type ChangedCells = readonly (readonly [readonly number[], string])[];
export type ColumnEdits = Map<number, [number, string][]>;
export type WorldLayerOptions = {
  revision?: number | string;
  changed?: ChangedCells;
  dirty?: Bounds;
  overrides?: (x: number, y: number, z: number) => string | undefined;
  overrideY?: readonly [number, number];
  packKey?: string;
  color?: (id: string) => number | undefined;
  texture?: (id: string) => Uint32Array | undefined;
  prepare?: (
    tiles: readonly BrowserTile[],
    signal: AbortSignal,
    extra?: readonly string[],
  ) => Promise<void>;
};

/** Compact immutable runs per column. Each triple is [bottom, top, packed RGB]. */
export interface Profile {
  start: Uint32Array;
  spans: Int32Array;
}
export interface FineTile {
  x: number;
  z: number;
  top: Int32Array;
  rgb: Uint32Array;
  textures?: (Uint32Array | undefined)[];
  profile?: Profile;
  /** Do not blend a user's painted columns into an unedited skyline. */
  edited?: Uint8Array;
  overflow?: boolean;
  shaded?: Uint32Array;
  size: number;
}

const invisible = /^minecraft:(?:(?:cave_|void_)?air|barrier|light|light_block)$/;

export function refine(
  tile: BrowserTile,
  resolve: (id: string) => number,
  overrides?: WorldLayerOptions['overrides'],
  range?: readonly [number, number],
  patches?: ColumnEdits,
  texture?: WorldLayerOptions['texture'],
): FineTile {
  const { chunkX: x, chunkZ: z, profilePalette, bands } = tile;
  const colors = new Map<string, number>();
  const color = (id: string) => {
    let value = colors.get(id);
    if (value === undefined) {
      value = resolve(id);
      colors.set(id, value);
    }
    return value;
  };
  const top = Int32Array.from(tile.top);
  const rgb = Uint32Array.from(tile.blocks, (state, i) =>
    top[i] === AIR ? 0xc1c7cf : color(state),
  );
  const result: FineTile = { x, z, top, rgb, size: top.byteLength + rgb.byteLength + 1024 };
  const patterns = () => {
    if (!texture) return;
    const faces = tile.blocks.map((state, i) => (top[i] === AIR ? undefined : texture(state)));
    if (range && bands && profilePalette) {
      for (let k = 0; k < bands.length; k += 4) {
        const slot = bands[k]!,
          y = top[slot]!;
        if (y >= bands[k + 1]! && y <= bands[k + 2]!)
          faces[slot] = texture(profilePalette[bands[k + 3]!]!);
      }
      for (let i = 0; i < 256; i++) {
        const y = top[i]!;
        if (y === AIR) continue;
        const change =
          patches?.get(i)?.find(([at]) => at === y)?.[1] ??
          overrides?.(x * 16 + (i & 15), y, z * 16 + (i >> 4));
        if (change) faces[i] = texture(change.split('[', 1)[0]!);
      }
    }
    if (faces.some(Boolean)) {
      result.textures = faces;
      result.size += faces.length * 8;
    }
  };
  if (!bands || !profilePalette) {
    patterns();
    return result;
  }
  const palette = profilePalette.map(color);
  const columns: number[][] = Array.from({ length: 256 }, () => []);
  for (let i = 0; i < bands.length; i += 4)
    columns[bands[i]!]!.push(bands[i + 1]!, bands[i + 2]!, palette[bands[i + 3]!]!);
  const start = new Uint32Array(257);
  const runs: number[] = [];
  for (let i = 0; i < 256; i++) {
    start[i] = runs.length;
    const col = columns[i]!;
    const sparse = patches?.get(i);
    if (!sparse && (!overrides || !range)) {
      for (const n of col) runs.push(n);
      continue;
    }
    // Split at changed voxels only, retaining original surfaces below deletions.
    const X = x * 16 + (i & 15),
      Z = z * 16 + (i >> 4);
    let p = 0,
      lo = col[0] ?? Infinity;
    const emit = (a: number, b: number, tint: number) => {
      if (a > b) return;
      if (runs.length > start[i]! && runs.at(-2) === a - 1 && runs.at(-1) === tint)
        runs[runs.length - 2] = b;
      else runs.push(a, b, tint);
    };
    const replace = (y: number, state: string) => {
      if (!result.edited) {
        result.edited = new Uint8Array(256);
        result.size += result.edited.byteLength;
      }
      result.edited[i] = 1;
      while (p < col.length && col[p + 1]! < y) {
        emit(lo, col[p + 1]!, col[p + 2]!);
        p += 3;
        lo = col[p] ?? Infinity;
      }
      if (lo <= y) {
        emit(lo, y - 1, col[p + 2]!);
        lo = y + 1;
      }
      const id = state.split('[', 1)[0]!;
      if (!invisible.test(id)) emit(y, y, color(id));
    };
    if (sparse) {
      for (const [y, state] of sparse) replace(y, state);
    } else if (range && overrides) {
      if (range[1] - range[0] > 4095) throw Error('修改范围过高，请使用稀疏修改列表');
      for (let y = range[0]; y <= range[1]; y++) {
        const state = overrides(X, y, Z);
        if (state !== undefined) replace(y, state);
      }
    }
    for (; p < col.length; p += 3) {
      emit(lo, col[p + 1]!, col[p + 2]!);
      lo = col[p + 3] ?? Infinity;
    }
    top[i] = runs.length > start[i]! ? runs.at(-2)! : AIR;
    rgb[i] = runs.length > start[i]! ? runs.at(-1)! : 0xc1c7cf;
  }
  start[256] = runs.length;
  patterns();
  if (runs.length <= 8192 * 3) {
    result.profile = { start, spans: Int32Array.from(runs) };
    result.size += start.byteLength + result.profile.spans.byteLength;
  }
  return result;
}

function shade(rgb: number, f: number) {
  const scale = (n: number) => Math.min(255, Math.round((n & 255) * f));
  return (scale(rgb >> 16) << 16) | (scale(rgb >> 8) << 8) | scale(rgb);
}

/** North-west light. Missing neighbours cast no shadow and create no false cliff. */
export function relief(tile: FineTile, lookup: (x: number, z: number) => FineTile | undefined) {
  if (tile.shaded) return tile.shaded;
  const around: (FineTile | undefined)[] = [];
  for (let dz = -1; dz <= 1; dz++)
    for (let dx = -1; dx <= 1; dx++) around.push(lookup(tile.x + dx, tile.z + dz));
  const height = (x: number, z: number, fallback: number) => {
    const y = around[4 + (x >> 4) + 3 * (z >> 4)]?.top[(x & 15) + 16 * (z & 15)];
    return y === undefined || y === AIR ? fallback : y;
  };
  tile.shaded = tile.rgb.map((c, i) => {
    const y = tile.top[i]!;
    if (y === AIR) return c;
    const x = i & 15,
      z = i >> 4;
    const west = height(x - 1, z, y),
      east = height(x + 1, z, y),
      north = height(x, z - 1, y),
      south = height(x, z + 1, y);
    const slope = east + south - west - north;
    const walls = Number(west > y) + Number(north > y) + Number(south > y) + Number(east > y);
    const rim = Number(west < y) + Number(north < y);
    let factor = 1 + Math.max(-0.17, Math.min(0.18, slope * 0.06)) - 0.035 * walls + 0.055 * rim;
    for (let d = 1; d <= 12; d++) {
      if (height(x - d, z - Math.ceil(d * 0.6), y) > y + d * 0.86) {
        factor *= 0.73 + 0.015 * d;
        break;
      }
    }
    return shade(c, factor);
  });
  return tile.shaded;
}
