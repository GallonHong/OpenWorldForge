import type { FineTile, Profile } from '../../client/src/world-browser/world-profile';
import type { HorizonTile } from './horizon';
import type { XYZ } from '@owf/client';

export type WorldLevel = 'neighbourhood' | 'skyline';
type Lookup = (x: number, z: number) => FineTile | undefined;
type Quad = [number, number, number, number, number, number, number];
const offset = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
] as const;
const directions = [0, 1, 4, 5] as const;
const fragmentLimit = 16384;
export type LayerCamera = { eye: XYZ; target: XYZ; perspective: boolean; pixels: number };
export function worldLevel(camera: LayerCamera, at: XYZ, prior?: WorldLevel): WorldLevel {
  const distance = ([x, y, z]: XYZ) =>
    Math.hypot(camera.eye[0] - x, camera.eye[1] - y, camera.eye[2] - z);
  const projected =
    camera.pixels * (camera.perspective ? distance(camera.target) / Math.max(1, distance(at)) : 1);
  return (prior === 'skyline' ? projected < 4.5 : projected <= 3.5) ? 'skyline' : 'neighbourhood';
}

// Join coplanar, identically coloured rectangles only. No interpolation through
// negative space, and no different tessellation heights on either side of a seam.
function join(input: Quad[], lane: 4 | 5) {
  const open = new Map<string, Quad>();
  const output: Quad[] = [];
  for (const q of input) {
    const axis = q[3] >> 1;
    const along = (axis + (lane === 4 ? 1 : 2)) % 3;
    const across = (axis + (lane === 4 ? 2 : 1)) % 3;
    const key = q[3] + ',' + q[axis] + ',' + q[across] + ',' + q[9 - lane] + ',' + q[6];
    const prev = open.get(key);
    if (prev && prev[along]! + prev[lane] === q[along]) prev[lane] += q[lane];
    else {
      open.set(key, q);
      output.push(q);
    }
  }
  return output;
}

/** Clip exact vertical intervals against known neighbours, including across chunks.
 * The far level simplifies material changes but never joins disjoint solid spans.
 */
export function buildFaces(
  tile: FineTile,
  lookup: Lookup,
  level: WorldLevel,
): Int32Array | undefined {
  const source = tile.profile;
  if (!source) return;
  const adjacent = offset.map(([dx, dz]) => lookup(tile.x + dx, tile.z + dz)?.profile);
  const quads: Quad[] = [];
  const { start, spans } = source;
  const far = level === 'skyline';
  // Reduce sub-pixel texture noise by sharing a representative colour at the
  // same height in a 4x4 footprint, while retaining the original roof outlines.
  const shades = new Map<number, number>();
  function tint(i: number, y: number, c: number) {
    if (!far || tile.edited?.[i]) return c;
    const key = y * 16 + ((i & 15) >> 2) + ((i >> 6) << 2);
    const t = shades.get(key);
    if (t !== undefined) return t;
    shades.set(key, c);
    return c;
  }
  for (let i = 0; i < 256; i++) {
    const x = i & 15,
      z = i >> 4;
    const X = tile.x * 16 + x,
      Z = tile.z * 16 + z;
    const end = start[i + 1]!;
    const beyond: (Profile | undefined)[] = [
      x === 0 ? adjacent[0] : source,
      x === 15 ? adjacent[1] : source,
      z === 0 ? adjacent[2] : source,
      z === 15 ? adjacent[3] : source,
    ];
    const indexes = [
      ((x - 1) & 15) + 16 * z,
      ((x + 1) & 15) + 16 * z,
      ((z - 1) & 15) * 16 + x,
      ((z + 1) & 15) * 16 + x,
    ];
    const cursor = beyond.map((p, n) => p?.start[indexes[n]!] ?? 0);
    for (let at = start[i]!; at < end; at += 3) {
      const lo = spans[at]!,
        original = spans[at + 2]!;
      if (at === start[i] || spans[at - 2]! + 1 < lo)
        quads.push([X, lo, Z, 2, 1, 1, tint(i, lo, original)]);
      if (far && !tile.edited?.[i])
        while (at + 3 < end && spans[at + 1]! + 1 === spans[at + 3]) at += 3;
      const hi = spans[at + 1]!,
        rgb = tint(i, hi, spans[at + 2]!);
      if (at + 3 === end || spans[at + 3]! > hi + 1) quads.push([X, hi, Z, 3, 1, 1, rgb]);
      for (let n = 0; n < 4; n++) {
        const other = beyond[n];
        const dir = directions[n]!;
        let y = lo;
        const emit = (last: number) => {
          if (last < y) return;
          const size = last - y + 1;
          quads.push([X, y, Z, dir, n < 2 ? size : 1, n < 2 ? 1 : size, rgb]);
        };
        if (other) {
          let k = cursor[n]!;
          const max = other.start[indexes[n]! + 1]!;
          while (k < max && other.spans[k + 1]! < y) k += 3;
          cursor[n] = k;
          while (k < max && other.spans[k]! <= hi) {
            emit(other.spans[k]! - 1);
            y = other.spans[k + 1]! + 1;
            if (y > hi) break;
            k += 3;
          }
        }
        emit(hi);
      }
      if (quads.length > fragmentLimit) return;
    }
  }
  const merged = join(join(quads, 4), 5);
  const output = new Int32Array(merged.length * 7);
  for (let i = 0; i < merged.length; i++) output.set(merged[i]!, i * 7);
  return output;
}

export interface HorizonEntry extends HorizonTile {
  faces: Int32Array;
  level: WorldLevel;
  serial: number;
  stacked: number;
  editedColumns: number;
  sides: number;
  undersides: number;
  highest: number;
  lowest: number;
}
type Record = { neighbors: (WeakRef<Profile> | undefined)[]; entry: HorizonEntry };
/** Cache keys hold weak links to source tiles. Source revisions and incoming
 * neighbours invalidate the four contact planes without flushing distant tiles. */
export class WorldMeshes {
  private serial = 0;
  private readonly entries = new WeakMap<FineTile, Record>();
  private readonly recent = new Map<HorizonEntry, WeakRef<FineTile>>();
  bytes = 0;
  constructor(public limit = 8 * 1024 * 1024) {}
  // Rebase only the overlap of the two footprints. Reuse processed tiles,
  // adding at most the vacated 3×3 from the already decoded column cache.
  bridge(
    cx: number,
    cz: number,
    oldX: number,
    oldZ: number,
    radius: number,
    previous: readonly HorizonEntry[],
    lookup: Lookup,
    camera: LayerCamera,
    automatic: boolean,
    maxFaces: number,
  ) {
    let left = maxFaces;
    const out: HorizonEntry[] = [];
    const include = (x: number, z: number, cached?: HorizonEntry) => {
      const d = Math.max(Math.abs(x - cx), Math.abs(z - cz));
      if (d <= 1 || d > radius || left <= 0) return;
      const tile = lookup(x, z);
      if (!tile?.profile) return;
      // Never resurrect an evicted entry, e.g. after a source or pack change.
      if (cached && this.entries.get(tile)?.entry !== cached) return;
      const entry = cached ?? this.resolve(tile, lookup, camera, automatic);
      if (!entry?.faces.length || entry.faces.length / 7 > left) return;
      left -= entry.faces.length / 7;
      out.push(entry);
    };
    for (let x = oldX - 1; x <= oldX + 1; x++)
      for (let z = oldZ - 1; z <= oldZ + 1; z++) include(x, z);
    for (const p of previous) include(Math.floor(p.x / 16), Math.floor(p.z / 16), p);
    return out;
  }
  trim() {
    while ((this.bytes > this.limit || this.recent.size > 4096) && this.recent.size) {
      const [entry, tile] = this.recent.entries().next().value!;
      this.recent.delete(entry);
      const key = tile.deref();
      if (key) this.entries.delete(key);
      this.bytes -= entry.faces.byteLength;
    }
  }
  resolve(
    tile: FineTile,
    lookup: Lookup,
    camera: LayerCamera,
    automatic: boolean,
  ): HorizonEntry | undefined {
    const { x, z, profile } = tile;
    if (!profile) return;
    const old = this.entries.get(tile);
    const y = tile.top[136] === -2147483648 ? (profile.spans[1] ?? 0) : tile.top[136]!;
    const level = automatic
      ? worldLevel(camera, [x * 16 + 8, y, z * 16 + 8], old?.entry.level)
      : 'neighbourhood';
    const neighbors = offset.map(([dx, dz]) => lookup(x + dx, z + dz)?.profile);
    if (old) {
      this.recent.delete(old.entry);
      if (
        old.entry.level === level &&
        neighbors.every((t, i) => (t ? t === old.neighbors[i]?.deref() : !old.neighbors[i]))
      ) {
        this.recent.set(old.entry, new WeakRef(tile));
        return old.entry;
      }
      this.bytes -= old.entry.faces.byteLength;
      this.entries.delete(tile);
    }
    const faces = buildFaces(tile, lookup, level);
    if (!faces) return;
    let stacked = 0,
      sides = 0,
      undersides = 0,
      highest = -Infinity,
      lowest = Infinity;
    for (let i = 0; i < 256; i++) {
      for (let p = profile.start[i]! + 3; p < profile.start[i + 1]!; p += 3) {
        if (profile.spans[p]! > profile.spans[p - 2]! + 1) {
          stacked++;
          break;
        }
      }
    }
    for (let i = 0; i < faces.length; i += 7) {
      const dir = faces[i + 3]!;
      if (dir === 2) undersides++;
      else if (dir === 3) {
        highest = Math.max(highest, faces[i + 1]!);
        lowest = Math.min(lowest, faces[i + 1]!);
      } else sides++;
    }
    const entry = {
      x: x * 16,
      z: z * 16,
      y,
      rgb: 0,
      faces,
      level,
      serial: ++this.serial,
      stacked,
      editedColumns: tile.edited?.reduce((total, n) => total + n, 0) ?? 0,
      sides,
      undersides,
      highest,
      lowest,
    };
    this.entries.set(tile, {
      entry,
      neighbors: neighbors.map((p) => (p ? new WeakRef(p) : undefined)),
    });
    this.recent.set(entry, new WeakRef(tile));
    this.bytes += faces.byteLength;
    this.trim();
    return entry;
  }
}
