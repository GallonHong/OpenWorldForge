import type { BrowserTile } from './desktop';
import { chunkKey } from './coords';

// Overview colours are only used for navigation. Neither extraction nor exact
// picking can be backed by a cached pixel.
export interface Stamp {
  index: number;
  height: number;
  restricted?: boolean;
  rgb: Uint32Array;
  evidence: number;
  /** Third quartile of each measured 8x8 roof. Never used as a voxel hit. */
  roofs?: Int16Array;
}
export interface Hotspot {
  x: number;
  z: number;
  score: number;
  chunks: number;
}
export type Point2 = readonly [number, number];
export const AIR = -2147483648;
export const UNKNOWN_ROOF = -32768;
export function measuredRoofs(top: ArrayLike<number>) {
  const roofs = new Int16Array(4).fill(UNKNOWN_ROOF);
  const heights = new Int16Array(64);
  for (let part = 0; part < 4; part++) {
    let n = 0;
    for (let z = (part >> 1) * 8; z < (part >> 1) * 8 + 8; z++)
      for (let x = (part & 1) * 8; x < (part & 1) * 8 + 8; x++) {
        const h = top[x + 16 * z];
        if (h === undefined || h < -2048 || h > 2048 || !Number.isInteger(h)) continue;
        heights[n++] = h;
      }
    // Reject large holes instead of inventing a plateau; a lone tower
    // antenna must not set the elevation of the surrounding buildings.
    if (n >= 56) roofs[part] = heights.subarray(0, n).sort()[Math.floor(n * 0.75)]!;
  }
  return roofs;
}
export const built =
  /(?:^|_)(?:bricks?|tiles|planks|glass|pane|concrete|terracotta|slab|stairs|lantern|fence|wall|wool|carpet|bookshelf|door|trapdoor|torch|rail|furnace|quartz|chiseled|polished|copper|crafting_table)(?:_|$)/;
const joinery =
  /(?:^|_)(?:stairs|slab|door|trapdoor|glass|pane|lantern|fence|bookshelf|carpet|torch|furnace|crafting_table)(?:_|$)/;

// A repeated, flat roof is useful even when only one building material is
// visible. Natural flat terrain or an isolated lamp does not make a hotspot.
export function summarize(tile: BrowserTile, color: (id: string) => number): Stamp {
  const { chunkX: x, chunkZ: z, blocks, top } = tile;
  if (tile.status !== 'loaded' || blocks.length !== 256 || top.length !== 256)
    throw Error('缺少完整地表');
  const rgb = new Uint32Array(16);
  let heightSum = 0,
    occupied = 0;
  let artificial = 0,
    details = 0,
    flat = 0;
  const kinds = new Set<string>();
  const palette = new Map<string, { rgb: number; artificial: boolean; detail: boolean }>();
  for (let i = 0; i < 16; i++) {
    let r = 0,
      g = 0,
      b = 0;
    for (let dy = 0; dy < 4; dy++)
      for (let dx = 0; dx < 4; dx++) {
        const j = (i >> 2) * 64 + dy * 16 + (i % 4) * 4 + dx;
        const id = blocks[j]!;
        let p = palette.get(id);
        if (!p) {
          const local = id.slice(id.indexOf(':') + 1);
          p = { rgb: color(id), artificial: built.test(local), detail: joinery.test(local) };
          palette.set(id, p);
        }
        const empty = top[j] === AIR;
        if (!empty) {
          heightSum += top[j]!;
          occupied++;
        }
        const tint = empty ? 0xc1c7cf : p.rgb;
        r += (tint >> 16) & 255;
        g += (tint >> 8) & 255;
        b += tint & 255;
        if (empty || !p.artificial) continue;
        artificial++;
        kinds.add(id);
        if (p.detail) details++;
        if (j % 16 !== 0 && top[j] === top[j - 1] && blocks[j - 1] === id) flat++;
      }
    rgb[i] = ((r >> 4) << 16) | ((g >> 4) << 8) | (b >> 4);
  }
  const evidence =
    artificial >= 12 && (flat >= 6 || details >= 4 || kinds.size >= 3)
      ? Math.min(
          255,
          artificial +
            Math.min(36, details * 3) +
            Math.min(30, kinds.size * 5) +
            Math.floor(flat / 4),
        )
      : 0;
  return {
    index: (x & 31) + (z & 31) * 32,
    rgb,
    evidence,
    height: occupied ? Math.round(heightSum / occupied) : AIR,
    roofs: measuredRoofs(top),
    restricted: !!tile.diagnostic,
  };
}
export class Sheet {
  // 0 = absent, 1 = scheduled, 2 = read, 3 = corrupt, 4 = unsupported, 5 = browse only.
  readonly status = new Uint8Array(1024);
  readonly origin: Point2;
  readonly colors = new Uint8ClampedArray(32 * 32 * 4);
  readonly scores = new Uint8Array(1024);
  readonly tops = new Int32Array(1024).fill(AIR);
  roofs?: Int16Array;
  detail?: Uint8ClampedArray;
  cacheKey = '';
  revision = 0;
  constructor(rx: number, rz: number) {
    this.origin = [rx * 512, rz * 512];
  }
  has(i: number) {
    return this.colors[i * 4 + 3] !== 0;
  }
  private writeDetail({ index: i, rgb }: Stamp) {
    if (!this.detail) return;
    const sx = (i % 32) * 4,
      sz = (i >> 5) * 4;
    for (let n = 0; n < 16; n++) {
      const value = rgb[n]!;
      const j = ((sz + (n >> 2)) * 128 + sx + (n % 4)) * 4;
      this.detail[j] = (value >> 16) & 255;
      this.detail[j + 1] = (value >> 8) & 255;
      this.detail[j + 2] = value & 255;
      this.detail[j + 3] = 255;
    }
  }
  // A checkpoint can lag the live survey. Fill known chunks from their coarse
  // pixels first, then refine only those that are present in both snapshots.
  rebuild(stamps: Stamp[]) {
    const src = new Uint32Array(this.colors.buffer);
    const dst = new Uint32Array(this.detail!.buffer);
    for (let i = 0; i < src.length; i++) {
      if (!this.has(i)) continue;
      const base = (i >> 5) * 512 + (i % 32) * 4;
      for (let j = base; j < base + 512; j += 128) dst.fill(src[i]!, j, j + 4);
    }
    for (const s of stamps) {
      if (this.has(s.index)) this.writeDetail(s);
    }
    this.revision++;
  }
  paint(stamp: Stamp) {
    const { index: i, rgb, evidence } = stamp;
    if (this.has(i)) return false;
    let r = 0,
      g = 0,
      b = 0;
    for (let n = 0; n < 16; n++) {
      const value = rgb[n]!,
        red = (value >> 16) & 255,
        green = (value >> 8) & 255,
        blue = value & 255;
      r += red;
      g += green;
      b += blue;
    }
    this.writeDetail(stamp);
    this.colors.set([r >> 4, g >> 4, b >> 4, 255], i * 4);
    this.scores[i] = evidence;
    this.status[i] = stamp.restricted ? 5 : 2;
    this.tops[i] = stamp.height;
    this.revision++;
    return true;
  }
}

export class SurfaceAtlas {
  layers?: import('./world-layers').WorldLayers;
  metrics?: import('./world-metrics').WorldMetrics;
  firstPaint?: () => void;
  nearestGap([x, z]: Point2) {
    let nearest: Point2 | undefined;
    let best = Infinity;
    let failed = false;
    for (const { origin, status } of this.sheets.values()) {
      for (let i = 0; i < status.length; i++) {
        const code = status[i]!;
        const problem = code === 3 || code === 4;
        if (!problem && (code !== 1 || failed)) continue;
        const px = origin[0] + 16 * (i & 31) + 8,
          pz = origin[1] + 16 * (i >> 5) + 8;
        const distance = (px - x) ** 2 + (pz - z) ** 2;
        if ((problem && !failed) || distance < best) {
          failed = problem;
          nearest = [px, pz];
          best = distance;
        }
      }
    }
    return nearest;
  }
  readonly sheets = new Map<string, Sheet>();
  private readonly detailed = new Map<string, Sheet>();
  private readonly unvisited = new Set<string>();
  private focused?: string;
  private readonly peaks = new Map<string, Hotspot>();
  private top: Hotspot[] = [];
  private dirty = false;
  roofBytes = 0;
  count = 0;
  restricted = 0;
  constructor(private readonly detailLimit = 96) {}
  private promote(key: string, sheet: Sheet) {
    if (this.detailLimit <= 0) return;
    if (sheet.detail) this.detailed.delete(key);
    else {
      if (this.detailed.size >= this.detailLimit) {
        // Once full, only a foreground visit may displace a resident page.
        if (this.focused && key !== this.focused) return;
        const k = this.unvisited.values().next().value ?? this.detailed.keys().next().value!;
        const s = this.detailed.get(k)!;
        this.unvisited.delete(k);
        this.detailed.delete(k);
        s.detail = undefined;
        s.revision++;
      }
      sheet.detail = new Uint8ClampedArray(128 * 128 * 4);
    }
    if (this.focused === key) this.unvisited.delete(key);
    else this.unvisited.add(key);
    this.detailed.set(key, sheet);
  }
  focus([x, z]: Point2) {
    const key = chunkKey(Math.floor(x / 512), Math.floor(z / 512));
    this.focused = key;
    const sheet = this.sheets.get(key);
    if (!sheet || this.detailLimit <= 0) return;
    if (sheet.detail) this.promote(key, sheet);
    else if (sheet.colors.some(Boolean)) return sheet.cacheKey || undefined;
    else if (sheet.status.includes(1)) this.promote(key, sheet);
  }
  restoreDetail(cacheKey: string, stamps: Stamp[]) {
    const key = this.focused;
    if (!key || !cacheKey) return false;
    const sheet = this.sheets.get(key);
    if (
      !sheet ||
      sheet.detail ||
      sheet.cacheKey !== cacheKey ||
      !stamps.some((s) => sheet.has(s.index))
    )
      return false;
    this.promote(key, sheet);
    sheet.rebuild(stamps);
    return true;
  }
  private sheetFor(rx: number, rz: number, allocate = true) {
    const key = chunkKey(rx, rz);
    let sheet = this.sheets.get(key);
    if (!sheet) {
      sheet = new Sheet(rx, rz);
      this.sheets.set(key, sheet);
      if (allocate) this.promote(key, sheet);
    }
    return sheet;
  }
  index(rx: number, rz: number, slots: Set<number>, uncertain = false, cacheKey = '') {
    const sheet = this.sheetFor(rx, rz, slots.size > 0);
    sheet.cacheKey = cacheKey;
    if (uncertain)
      for (let i = 0; i < 1024; i++) {
        if (!sheet.has(i)) sheet.status[i] = 1;
      }
    for (const i of slots) if (!sheet.has(i)) sheet.status[i] = 1;
    sheet.revision++;
  }
  failure(rx: number, rz: number, i: number, unsupported = false) {
    const sheet = this.sheetFor(rx, rz);
    sheet.status[i] = unsupported ? 4 : 3;
    sheet.revision++;
  }
  add(rx: number, rz: number, stamp: Stamp) {
    const sheet = this.sheetFor(rx, rz);
    if (!sheet.paint(stamp)) return;
    if (stamp.roofs && stamp.roofs.length === 4) {
      // Independent of the transient exact mesh cache. An enormous, sparse
      // file cannot allocate a full 8x8 elevation index for every region.
      if (!sheet.roofs && this.roofBytes < 8 * 1024 * 1024) {
        sheet.roofs = new Int16Array(4096).fill(UNKNOWN_ROOF);
        this.roofBytes += sheet.roofs.byteLength;
      }
      sheet.roofs?.set(stamp.roofs, 4 * stamp.index);
    }
    this.count++;
    if (stamp.restricted) this.restricted++;
    if (!stamp.evidence) return;
    const cx = rx * 32 + (stamp.index % 32),
      cz = rz * 32 + (stamp.index >> 5);
    const bin = chunkKey(Math.floor(cx / 4), Math.floor(cz / 4));
    const old = this.peaks.get(bin);
    // Always land in a real observed chunk, never in the gap between two roofs.
    const prev = old ? this.scoreAt(Math.floor(old.x / 16), Math.floor(old.z / 16)) : 0;
    const replace =
      !old ||
      stamp.evidence > prev ||
      (stamp.evidence === prev &&
        (cx * 16 + 8 < old.x || (cx * 16 + 8 === old.x && cz * 16 + 8 < old.z)));
    this.peaks.set(bin, {
      x: replace ? cx * 16 + 8 : old.x,
      z: replace ? cz * 16 + 8 : old.z,
      score: (old?.score ?? 0) + stamp.evidence,
      chunks: (old?.chunks ?? 0) + 1,
    });
    this.dirty = true;
  }
  private scoreAt(x: number, z: number) {
    return (
      this.sheets.get(chunkKey(Math.floor(x / 32), Math.floor(z / 32)))?.scores[
        (x & 31) + (z & 31) * 32
      ] ?? 0
    );
  }
  hotspots() {
    if (this.dirty) {
      // Coalesce neighbouring cells across both negative coordinates and region borders.
      const sorted = Array.from(this.peaks.values()).sort(
        (a, b) => b.score - a.score || a.x - b.x || a.z - b.z,
      );
      this.top = [];
      for (const p of sorted) {
        if (this.top.every((q) => Math.hypot(q.x - p.x, q.z - p.z) >= 64)) this.top.push(p);
        if (this.top.length === 48) break;
      }
      this.dirty = false;
    }
    return this.top;
  }
}
export function anchoredCenter(center: Point2, delta: Point2, scale: number, next: number): Point2 {
  return [
    center[0] + delta[0] * (1 / scale - 1 / next),
    center[1] + delta[1] * (1 / scale - 1 / next),
  ];
}
