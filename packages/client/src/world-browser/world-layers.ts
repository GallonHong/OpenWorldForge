import { chunkKey } from './coords';
import type { BrowserTile, DesktopWorld } from './desktop';
import type { Point2 } from './surface-atlas';
import {
  refine,
  relief,
  type Bounds,
  type FineTile,
  type WorldLayerOptions,
  type ChangedCells,
  type ColumnEdits,
} from './world-profile';

export type SceneArea = { center: Point2; radius: number; direction: Point2; budget: number };
type Job = { x: number; z: number; weight: number };
type Reader = Pick<DesktopWorld, 'scanWindow'>;
type Area = { center: Point2; rx: number; rz: number; direction: Point2 };
const MiB = 1024 * 1024;
const chunk = (n: number) => Math.floor(n / 16);
const group = (n: number) => Math.floor(n / 3) * 3 + 1;
const world = (c: number) => Math.max(-30000000, Math.min(30000015, c * 16 + 8));
const empty = () => {};

/** One owner per DesktopWorld. A new source or dimension always owns a fresh layer. */
export class WorldLayers {
  private readonly cache = new Map<string, FineTile>();
  private readonly changed = new Map<string, readonly [number, number]>();
  private patches = new Map<string, ColumnEdits>();
  private readonly listeners = new Set<() => void>();
  private map?: Area;
  private mapExtent: Point2 = [0, 0];
  private scene?: SceneArea;
  private options: WorldLayerOptions = {};
  private allEdited = false;
  private maxBytes = 32 * MiB;
  private used = 0;
  private request?: AbortController;
  private jobs: Job[] = [];
  private wanted = new Set<string>();
  private ranks = new Map<string, number>();
  private readonly emptyChunks = new Set<string>();
  private running = false;
  private busy = false;
  private paused = false;
  private closed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private signature = '';
  private failed = 0;
  private over = 0;
  private fetched = 0;
  private evicted = 0;
  private restored = 0;
  grid = true;
  labels = true;
  shadows = true;
  revision = 0;
  constructor(
    private readonly reader: Reader,
    private readonly color: (id: string) => number,
    private readonly redraw: () => void = empty,
    private readonly exists: (x: number, z: number) => boolean = () => true,
    private readonly readFine?: (coords: Point2[]) => Promise<FineTile[]>,
    private readonly follow?: (center: Point2) => void,
  ) {}
  get stats() {
    return {
      bytes: this.used,
      limit: this.maxBytes,
      tiles: this.cache.size,
      pending: this.jobs.length + (this.request ? 1 : 0),
      failed: this.failed,
      over: this.over,
      reads: this.fetched,
      evicted: this.evicted,
      restored: this.restored,
    };
  }
  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
  private notify() {
    if (this.closed || this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      for (const listen of this.listeners) listen();
      if (!this.scene) this.redraw();
    }, 110);
  }
  toggle(key: 'grid' | 'labels' | 'shadows') {
    this[key] = !this[key];
    this.redraw();
  }
  tile = (x: number, z: number) => this.cache.get(chunkKey(x, z));
  edited(x: number, z: number) {
    return this.changed.has(chunkKey(x, z));
  }
  *edits() {
    for (const key of this.changed.keys()) yield key.split(',').map(Number) as [number, number];
  }
  fine(tile: FineTile) {
    return this.shadows ? relief(tile, this.tile) : tile.rgb;
  }
  *visible() {
    if (!this.scene) {
      yield* this.cache.values();
      return;
    }
    for (const key of this.wanted) {
      const tile = this.cache.get(key);
      if (tile) yield tile;
    }
  }
  private remove(key: string) {
    const old = this.cache.get(key);
    if (!old) return;
    this.cache.delete(key);
    this.used -= old.size;
    this.unshade(old.x, old.z);
    this.revision++;
  }
  private unshade(x: number, z: number) {
    for (let a = x - 1; a <= x + 1; a++)
      for (let b = z - 1; b <= z + 1; b++) {
        const t = this.tile(a, b);
        if (t) t.shaded = undefined;
      }
  }
  private trim() {
    while (this.used > this.maxBytes && this.cache.size) {
      this.remove(this.cache.keys().next().value!);
      this.evicted++;
    }
  }
  setBusy(value: boolean) {
    this.busy = value;
    if (value) this.request?.abort();
    else void this.pump();
  }
  private get suspended() {
    return this.busy || (!this.scene && this.paused);
  }
  suspend(paused: boolean) {
    this.paused = paused;
    if (this.suspended) this.request?.abort();
    else void this.pump();
  }
  retry() {
    this.paused = false;
    this.failed = 0;
    this.over = 0;
    this.emptyChunks.clear();
    for (const [key, t] of this.cache) if (t.overflow) this.remove(key);
    this.plan(true);
  }
  setOptions(next: WorldLayerOptions) {
    const prev = this.options;
    this.options = next;
    const colors = prev.packKey !== next.packKey || prev.prepare !== next.prepare;
    const edits = prev.revision !== next.revision || !!prev.overrides !== !!next.overrides;
    if (next.changed || prev.changed) {
      if (prev.changed !== next.changed || edits) this.applyChanges(next.changed ?? []);
    } else if (edits) this.invalidate(next.dirty, next.revision);
    if (colors) this.reset();
  }
  private applyChanges(rows: ChangedCells) {
    const patches = new Map<string, ColumnEdits>();
    for (const [point, state] of rows) {
      const x = point[0]!,
        y = point[1]!,
        z = point[2]!;
      const key = chunkKey(chunk(x), chunk(z)),
        slot = (x & 15) + 16 * (z & 15);
      let columns = patches.get(key);
      if (!columns) patches.set(key, (columns = new Map()));
      let list = columns.get(slot);
      if (!list) columns.set(slot, (list = []));
      list.push([y, state]);
    }
    for (const cols of patches.values())
      for (const list of cols.values()) list.sort((a, b) => a[0] - b[0]);
    let changed = false;
    for (const key of new Set([...patches.keys(), ...this.patches.keys()])) {
      const old = this.patches.get(key),
        next = patches.get(key);
      if (
        old &&
        next &&
        old.size === next.size &&
        Array.from(next).every(([slot, list]) => {
          const previous = old.get(slot);
          return (
            previous?.length === list.length &&
            list.every(([y, state], i) => previous[i]![0] === y && previous[i]![1] === state)
          );
        })
      )
        continue;
      this.remove(key);
      changed = true;
    }
    this.patches = patches;
    this.changed.clear();
    for (const key of patches.keys()) this.changed.set(key, [0, 0]);
    this.allEdited = false;
    if (changed) {
      this.request?.abort();
      this.plan(true);
      this.notify();
    }
  }
  private reset() {
    this.request?.abort();
    this.cache.clear();
    this.used = 0;
    this.revision++;
    this.plan(true);
    this.notify();
  }
  invalidate(bounds: Bounds | undefined, revision?: number | string) {
    this.options = { ...this.options, revision };
    this.request?.abort();
    if (!this.options.overrides) {
      this.changed.clear();
      this.allEdited = false;
    }
    if (
      !bounds ||
      (chunk(bounds[1][0]!) - chunk(bounds[0][0]!) + 1) *
        (chunk(bounds[1][2]!) - chunk(bounds[0][2]!) + 1) >
        4096 ||
      this.changed.size > 8192
    ) {
      this.changed.clear();
      this.allEdited = !!this.options.overrides;
      this.reset();
      return;
    }
    const [a, b] = bounds;
    for (let x = chunk(a[0]!); x <= chunk(b[0]!); x++)
      for (let z = chunk(a[2]!); z <= chunk(b[2]!); z++) {
        const key = chunkKey(x, z);
        const old = this.changed.get(key);
        if (this.options.overrides)
          this.changed.set(key, [
            Math.min(a[1]!, old?.[0] ?? Infinity),
            Math.max(b[1]!, old?.[1] ?? -Infinity),
          ]);
        this.remove(key);
      }
    this.revision++;
    this.plan(true);
    this.notify();
  }
  mapView(center: Point2, scale: number, w: number, h: number) {
    const radius = (length: number) =>
      scale < 0.35 ? 0 : Math.min(24, Math.ceil(length / (32 * scale)) + 1);
    const previous = this.map?.center;
    this.map = { center, rx: radius(w), rz: radius(h), direction: [0, 0] };
    this.mapExtent = [Math.ceil(w / (32 * scale)) + 1, Math.ceil(h / (32 * scale)) + 1];
    if (!this.scene) {
      if (
        !this.busy &&
        (!previous ||
          chunk(previous[0]) !== chunk(center[0]) ||
          chunk(previous[1]) !== chunk(center[1]))
      )
        this.follow?.(center);
      this.plan();
    }
  }
  sceneView(scene?: SceneArea) {
    this.scene = scene;
    if (scene) {
      this.maxBytes = Math.max(4, Math.min(128, scene.budget)) * MiB;
      this.trim();
    }
    this.plan();
  }
  private plan(force = false) {
    if (this.closed) return;
    const scene = this.scene;
    const area = scene ? { ...scene, rx: scene.radius, rz: scene.radius } : this.map;
    if (!area) {
      this.signature = '';
      this.jobs = [];
      this.wanted.clear();
      this.request?.abort();
      return;
    }
    const {
      rx,
      rz,
      direction: [dx, dz],
    } = area;
    const [x, z] = area.center.map(chunk) as [number, number];
    const signature = [
      !!scene,
      x,
      z,
      rx,
      rz,
      Math.round(dx * 4),
      Math.round(dz * 4),
      this.maxBytes,
      scene ? '' : this.mapExtent.join(','),
    ].join('/');
    if (!force && this.signature === signature) return;
    this.signature = signature;
    const before = this.wanted;
    this.wanted = new Set();
    this.ranks.clear();
    const jobs = new Map<string, Job>();
    const cached: Job[] = [];
    const include = (a: number, b: number) => {
      const key = chunkKey(a, b),
        item = this.cache.get(key);
      const needsProfile = !!scene || this.changed.has(key) || this.allEdited;
      if (!item && (!this.exists(a, b) || this.emptyChunks.has(key))) return;
      this.wanted.add(key);
      const weight = Math.hypot(a - x, b - z) - 0.38 * ((a - x) * dx + (b - z) * dz);
      this.ranks.set(key, weight);
      if (item && (!needsProfile || item.profile || item.overflow)) {
        cached.push({ x: a, z: b, weight });
        return;
      }
      const gx = group(a),
        gz = group(b),
        k = chunkKey(gx, gz);
      if ((jobs.get(k)?.weight ?? Infinity) > weight) jobs.set(k, { x: gx, z: gz, weight });
    };
    if (rx && rz)
      for (let a = x - rx; a <= x + rx; a++) for (let b = z - rz; b <= z + rz; b++) include(a, b);
    if (!scene)
      for (const [a, b] of this.edits()) {
        if (
          Math.abs(a - x) <= this.mapExtent[0] &&
          Math.abs(b - z) <= this.mapExtent[1] &&
          !this.wanted.has(chunkKey(a, b))
        )
          include(a, b);
      }
    // Protect the centre on LRU pressure, including repeated returns to old places.
    for (const job of cached.sort((a, b) => b.weight - a.weight)) {
      const key = chunkKey(job.x, job.z);
      const t = this.cache.get(key)!;
      this.cache.delete(key);
      this.cache.set(key, t);
    }
    if (this.request && this.active && !jobs.has(this.active)) this.request.abort();
    this.jobs = [...jobs.values()].sort((a, b) => a.weight - b.weight);
    if (before.size !== this.wanted.size || force) this.notify();
    void this.pump();
  }
  private active?: string;
  private needsProfile(x: number, z: number) {
    return !!this.scene || this.allEdited || this.changed.has(chunkKey(x, z));
  }
  private async pump() {
    if (this.running || this.closed || this.suspended) return;
    this.running = true;
    try {
      while (this.jobs.length && !this.suspended && !this.closed) {
        const job = this.jobs.shift()!,
          { x, z } = job;
        let profile = false;
        const missing: Point2[] = [];
        for (let a = x - 1; a <= x + 1; a++)
          for (let b = z - 1; b <= z + 1; b++) {
            if (!this.wanted.has(chunkKey(a, b))) continue;
            const t = this.tile(a, b);
            if (t && (!this.needsProfile(a, b) || t.profile || t.overflow)) continue;
            missing.push([a, b]);
            profile ||= this.needsProfile(a, b);
          }
        if (!missing.length) continue;
        const request = new AbortController();
        this.request = request;
        this.active = chunkKey(x, z);
        try {
          if (!profile && this.readFine && !this.options.color && !this.options.prepare) {
            const rows = await this.readFine(missing).catch(() => []);
            request.signal.throwIfAborted();
            for (const row of rows) {
              if (this.offer(row)) this.restored++;
            }
            if (missing.every(([a, b]) => this.tile(a, b))) continue;
          }
          const tiles = await this.reader.scanWindow(world(x), world(z), request.signal, profile);
          request.signal.throwIfAborted();
          if (this.options.prepare) {
            const extra = new Set<string>();
            for (const t of tiles) {
              const patches = this.patches.get(chunkKey(t.chunkX, t.chunkZ));
              if (patches)
                for (const column of patches.values())
                  for (const [, state] of column) extra.add(state.split('[', 1)[0]!);
            }
            await this.options.prepare(tiles, request.signal, [...extra]);
          }
          request.signal.throwIfAborted();
          this.fetched++;
          for (const tile of tiles) {
            if (tile.status === 'corrupted' || tile.status === 'unsupported') this.failed++;
            if (tile.status === 'ungenerated') {
              this.emptyChunks.add(chunkKey(tile.chunkX, tile.chunkZ));
              if (this.emptyChunks.size > 8192)
                this.emptyChunks.delete(this.emptyChunks.values().next().value!);
            }
            this.accept(tile, profile);
          }
        } catch {
          if (!request.signal.aborted) this.failed++;
          else if (
            !this.closed &&
            missing.some(([a, b]) => this.wanted.has(chunkKey(a, b))) &&
            !this.jobs.some((j) => j.x === x && j.z === z)
          )
            this.jobs.unshift(job);
        } finally {
          this.request = undefined;
          this.active = undefined;
          this.notify();
        }
        if (this.jobs.length) await new Promise<void>((resolve) => setTimeout(resolve, 8));
      }
    } finally {
      this.running = false;
    }
  }
  // Only source-coloured, unmodified data can be restored from the disk cache.
  offer(tile: FineTile) {
    const { x, z } = tile,
      key = chunkKey(x, z);
    if (
      this.closed ||
      this.options.color ||
      this.options.prepare ||
      this.cache.has(key) ||
      !this.wanted.has(key) ||
      this.needsProfile(x, z)
    )
      return false;
    this.store(key, tile);
    return true;
  }
  accept(tile: BrowserTile, profile = false) {
    const { chunkX: x, chunkZ: z } = tile;
    const key = chunkKey(x, z);
    if (tile.status !== 'loaded' || !this.wanted.has(key) || this.closed) return;
    if (
      this.cache.get(key)?.profile ||
      (!profile && (this.needsProfile(x, z) || this.cache.has(key)))
    )
      return;
    const range =
      this.changed.get(key) ??
      (this.allEdited ? (this.options.overrideY ?? ([-64, 319] as const)) : undefined);
    const next = refine(
      tile,
      (id) => this.options.color?.(id) ?? this.color(id),
      this.options.overrides,
      range,
      this.patches.get(key),
      this.options.texture,
    );
    if (profile && !next.profile) {
      this.over++;
      next.overflow = true;
      if (range) return;
    }
    this.store(key, next);
  }
  private store(key: string, next: FineTile) {
    const { x, z } = next;
    this.remove(key);
    // Avoid displacing the focus with a late, distant response.
    while (this.used + next.size > this.maxBytes && this.cache.size) {
      let victim: string | undefined;
      let distance = this.ranks.get(key) ?? 0;
      for (const candidate of this.cache.keys()) {
        const rank = this.ranks.get(candidate) ?? Infinity;
        if (rank > distance) {
          victim = candidate;
          distance = rank;
          if (rank === Infinity) break;
        }
      }
      if (!victim) return;
      this.remove(victim);
      this.evicted++;
    }
    this.cache.set(key, next);
    this.unshade(x, z);
    this.used += next.size;
    this.trim();
    this.revision++;
    this.notify();
  }
  close() {
    this.closed = true;
    this.request?.abort();
    clearTimeout(this.timer);
    this.cache.clear();
    this.changed.clear();
    this.patches.clear();
    this.wanted.clear();
    this.listeners.clear();
    this.ranks.clear();
    this.emptyChunks.clear();
    this.used = 0;
    this.jobs = [];
  }
}
