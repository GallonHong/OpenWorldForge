import type { DesktopWorld, SurfaceRegion } from './desktop';
import { chunkKey } from './coords';
import { SurfaceAtlas, summarize, type Point2, type Stamp } from './surface-atlas';
import { openSurfaceStore, type SurfaceStore } from './surface-store';
import { refine, type FineTile } from './world-profile';

type Reader = Pick<DesktopWorld, 'surfaceIndex' | 'scanWindow'>;
type RegionJobs = { x: number; z: number; key: string; jobs: Map<number, number[]> };
export type Pace = 'slow' | 'normal' | 'fast';
export interface SurveyState {
  atlas: SurfaceAtlas;
  total: number;
  done: number;
  restored: number;
  failed: number;
  diagnostic?: string;
  readingAt?: Point2;
  waiting?: 'foreground' | 'reading' | 'index';
  indexing: boolean;
  paused: boolean;
  cancelled: boolean;
  pace: Pace;
  volatile: boolean;
  finished: boolean;
}
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const validStamp = (s: Stamp) =>
  s &&
  Number.isInteger(s.index) &&
  s.index >= 0 &&
  s.index < 1024 &&
  Number.isInteger(s.height) &&
  s.height >= -2147483648 &&
  s.height <= 2147483647 &&
  Number.isInteger(s.evidence) &&
  s.evidence >= 0 &&
  s.evidence <= 255 &&
  (s.restricted === undefined || typeof s.restricted === 'boolean') &&
  (!s.roofs ||
    (s.roofs instanceof Int16Array &&
      s.roofs.length === 4 &&
      s.roofs.every((h) => h === -32768 || (h >= -2048 && h <= 2048)))) &&
  s.rgb instanceof Uint32Array &&
  s.rgb.length === 16;
export function planRegion(
  r: SurfaceRegion,
  restored: readonly Stamp[],
  atlas: SurfaceAtlas,
  cacheKey = '',
) {
  const [x, z] = r.region;
  const remaining = new Set(r.chunks.map(([cx, cz]) => (cx & 31) + (cz & 31) * 32));
  const resident = atlas.sheets.get(chunkKey(x, z));
  if (resident) for (const i of remaining) if (resident.has(i)) remaining.delete(i);
  atlas.index(x, z, remaining, !!r.diagnostic, cacheKey);
  for (const s of restored) {
    if (validStamp(s) && remaining.delete(s.index)) atlas.add(x, z, s);
  }
  const jobs = new Map<number, number[]>();
  for (const i of remaining) {
    const id = Math.floor((i % 32) / 3) + Math.floor(i / 96) * 11;
    let list = jobs.get(id);
    if (!list) jobs.set(id, (list = []));
    list.push(i);
  }
  return jobs;
}
// Deterministic dispersed samples, then fill gaps. Near the camera, jump straight
// to the nearest missing job instead of walking there one window at a time.
export class SurfaceSurvey {
  readonly atlas = new SurfaceAtlas();
  private readonly lifetime = new AbortController();
  private readonly queue = new Map<string, RegionJobs>();
  private readonly pending = new Map<AbortController, Point2>();
  private passController?: AbortController;
  private running?: Promise<void>;
  private retrying = false;
  private state: SurveyState = {
    atlas: this.atlas,
    total: 0,
    done: 0,
    restored: 0,
    failed: 0,
    indexing: true,
    paused: false,
    cancelled: false,
    pace: 'normal',
    volatile: false,
    finished: false,
  };
  private busy = false;
  private focus: Point2 = [0, 0];
  private ahead: Point2 = [0, 0];
  private pass = 0;
  private urgent = false;
  private lastSuccess = 0;
  private watchdog?: ReturnType<typeof setTimeout>;
  private last = -Infinity;
  private cache?: SurfaceStore;
  private requested?: string;
  private reading?: string;
  private wake?: () => void;
  constructor(
    private reader: Reader,
    private color: (id: string) => number,
    private update: (s: SurveyState) => void,
    private open: () => Promise<SurfaceStore> = openSurfaceStore,
    private readonly style = 'v4',
  ) {}
  private emit(force = false) {
    if (this.lifetime.signal.aborted) return;
    const now = performance.now();
    if (!force && now - this.last < 150) return;
    this.last = now;
    const readingAt = this.pending.values().next().value;
    const waiting =
      this.state.finished ||
      this.state.cancelled ||
      this.state.paused ||
      now - this.lastSuccess < 1600
        ? undefined
        : this.busy
          ? 'foreground'
          : readingAt
            ? 'reading'
            : 'index';
    this.update({ ...this.state, done: this.atlas.count, readingAt, waiting });
  }
  redraw = () => this.emit(true);
  private watch() {
    if (this.lifetime.signal.aborted || this.state.cancelled || this.state.finished) return;
    this.watchdog = setTimeout(() => {
      if (performance.now() - this.lastSuccess >= 1600 && !this.state.paused) this.emit();
      this.watch();
    }, 1600);
  }
  private interrupt(at?: Point2) {
    for (const [request, [x, z]] of this.pending)
      if (!at || Math.hypot(at[0] - x, at[1] - z) > 144) request.abort();
  }
  readFine = async (coords: Point2[]) => {
    if (!this.cache?.readFine) return [];
    const keys = coords.flatMap(([x, z]) => {
      const key = this.atlas.sheets.get(chunkKey(x >> 5, z >> 5))?.cacheKey;
      return key ? [{ x, z, key }] : [];
    });
    if (!keys.length) return [];
    try {
      return await this.cache.readFine(keys);
    } catch {
      return [];
    }
  };
  setFocus(at: Point2, busy = false) {
    if (this.lifetime.signal.aborted) return;
    this.busy = busy;
    this.atlas.layers?.setBusy(busy);
    this.requested = undefined;
    if (!busy) {
      const dx = at[0] - this.focus[0],
        dz = at[1] - this.focus[1];
      const d = Math.hypot(dx, dz);
      if (d > 48) {
        this.urgent = true;
        this.interrupt(at);
      }
      this.ahead = d > 0 && d <= 64 ? [at[0] + (dx * 48) / d, at[1] + (dz * 48) / d] : at;
      this.focus = at;
      const key = this.atlas.focus(at);
      if (key && this.cache && this.reading !== key) {
        this.requested = key;
        if (!this.reading) void this.restoreFocus();
      }
    }
    if (busy) this.interrupt();
    this.wake?.();
  }
  // One in-flight read and one replaceable destination, even during rapid travel.
  private async restoreFocus() {
    while (this.requested && this.cache && !this.lifetime.signal.aborted) {
      const key = this.requested;
      this.requested = undefined;
      this.reading = key;
      let rows: Stamp[];
      try {
        rows = await this.cache.read(key);
      } catch {
        // An optional refinement failure leaves the coarse sheet usable.
        continue;
      } finally {
        this.reading = undefined;
      }
      if (this.lifetime.signal.aborted || this.busy || !this.cache) return;
      if (this.atlas.restoreDetail(key, rows.filter(validStamp))) this.emit(true);
    }
  }
  configure(paused: boolean, pace: Pace) {
    if (this.state.cancelled) return;
    this.state.paused = paused;
    this.state.pace = pace;
    if (paused) this.interrupt();
    this.atlas.layers?.suspend(paused);
    this.wake?.();
    this.emit(true);
  }
  cancel() {
    if (this.lifetime.signal.aborted) return;
    this.state.cancelled = true;
    this.state.indexing = false;
    this.state.paused = false;
    this.passController?.abort();
    this.interrupt();
    this.queue.clear();
    this.atlas.layers?.suspend(true);
    this.wake?.();
    this.emit(true);
  }
  async retry() {
    if (this.lifetime.signal.aborted || this.retrying) return;
    this.retrying = true;
    if (this.running) {
      this.cancel();
      await this.running;
    }
    this.retrying = false;
    if (this.lifetime.signal.aborted) return;
    Object.assign(this.state, {
      cancelled: false,
      paused: false,
      finished: false,
      indexing: true,
      failed: 0,
      total: 0,
      diagnostic: undefined,
    });
    this.atlas.layers?.retry();
    return this.run();
  }
  close() {
    this.lifetime.abort();
    this.atlas.layers?.close();
    this.requested = undefined;
    this.interrupt();
    this.wake?.();
    this.cache?.close();
    this.cache = undefined;
    this.queue.clear();
  }
  private unavailable() {
    this.cache?.close();
    this.cache = undefined;
    this.state.volatile = true;
  }
  private fail(reason: unknown, count = 1) {
    this.state.failed += count;
    this.state.diagnostic ??= reason instanceof Error ? reason.message : String(reason);
  }
  private async index(r: SurfaceRegion, signal: AbortSignal) {
    signal.throwIfAborted();
    const [x, z] = r.region;
    if (r.diagnostic) this.fail(r.diagnostic);
    // v4 skips invisible barrier/light markers in the shared native surface scan.
    const key = r.fingerprint ? this.style + '/main/' + r.fingerprint + '/' + chunkKey(x, z) : '';
    const previousKey = this.atlas.sheets.get(chunkKey(x, z))?.cacheKey;
    if (previousKey && key !== previousKey) throw Error('来源区域已变化，请重新选择原始存档');
    let previous: Stamp[] = [];
    if (this.cache && key) {
      try {
        previous = await this.cache.read(key);
      } catch {
        this.unavailable();
      }
    }
    signal.throwIfAborted();
    const before = this.atlas.count;
    const jobs = planRegion(r, previous, this.atlas, key);
    this.state.total += r.chunks.length;
    this.state.restored += this.atlas.count - before;
    if (this.atlas.count > before) this.lastSuccess = performance.now();
    if (jobs.size) this.queue.set(chunkKey(x, z), { x, z, key, jobs });
    this.wake?.();
    this.emit();
    while ((this.busy || this.state.paused) && !signal.aborted) await sleep(60);
    signal.throwIfAborted();
  }
  private choose() {
    const [x, z] = !this.urgent && this.pass % 4 === 2 ? this.ahead : this.focus;
    let region = this.queue.values().next().value!;
    let id: number | undefined;
    if (this.urgent || this.pass % 4 !== 3) {
      let best = 128 ** 2;
      const a = Math.floor(x / 512),
        b = Math.floor(z / 512);
      for (let u = a - 1; u <= a + 1; u++)
        for (let v = b - 1; v <= b + 1; v++) {
          const r = this.queue.get(chunkKey(u, v));
          if (!r) continue;
          for (const j of r.jobs.keys()) {
            const d =
              (u * 512 + (j % 11) * 48 + 24 - x) ** 2 +
              (v * 512 + Math.floor(j / 11) * 48 + 24 - z) ** 2;
            if (d < best) {
              best = d;
              region = r;
              id = j;
            }
          }
        }
    }
    if (id === undefined) {
      const ids = Array.from(region.jobs.keys());
      id = ids[(this.pass * 47 + Math.floor(ids.length / 2)) % ids.length]!;
    }
    this.urgent = false;
    return { region, id };
  }
  private async step() {
    const { region: r, id } = this.choose();
    const indices = r.jobs.get(id)!;
    const x = r.x * 32 + (id % 11) * 3 + 1,
      z = r.z * 32 + Math.floor(id / 11) * 3 + 1;
    const request = new AbortController();
    // Reserve before the first await. A sibling in this batch must never
    // schedule the same cells or remove a retried window from the queue.
    r.jobs.delete(id);
    const key = chunkKey(r.x, r.z);
    this.queue.delete(key);
    if (r.jobs.size) this.queue.set(key, r);
    this.pass++;
    this.pending.set(request, [x * 16 + 8, z * 16 + 8]);
    if (this.pass === 1) this.emit(true);
    const stamps: Stamp[] = [];
    const fine: FineTile[] = [];
    try {
      const coord = (n: number) => n * 16 + 8;
      const tiles = await this.reader.scanWindow(coord(x), coord(z), request.signal);
      if (request.signal.aborted) return;
      for (const i of indices) {
        const tile = tiles.find(
          (t) => t.chunkX === r.x * 32 + (i % 32) && t.chunkZ === r.z * 32 + (i >> 5),
        );
        if (tile?.status !== 'loaded') {
          this.atlas.failure(r.x, r.z, i, tile?.status === 'unsupported');
          this.fail(tile?.diagnostic ?? '索引与读取结果不一致');
          continue;
        }
        try {
          const s = summarize(tile, this.color);
          if (this.atlas.layers || this.cache?.readFine) {
            const raster = refine(tile, this.color);
            fine.push(raster);
            this.atlas.layers?.offer(raster);
          }
          this.atlas.add(r.x, r.z, s);
          stamps.push(s);
        } catch (e) {
          this.atlas.failure(r.x, r.z, i);
          this.fail(e);
        }
      }
    } catch (e) {
      if (request.signal.aborted) return;
      for (const i of indices) this.atlas.failure(r.x, r.z, i);
      this.fail(e, indices.length);
    } finally {
      this.pending.delete(request);
      if (
        request.signal.aborted &&
        !this.lifetime.signal.aborted &&
        !this.state.cancelled &&
        !this.passController?.signal.aborted
      ) {
        r.jobs.set(id, indices);
        this.queue.set(key, r);
      }
    }
    if (stamps.length) this.lastSuccess = performance.now();
    if (this.cache && r.key && stamps.length) {
      try {
        await this.cache.save(r.key, stamps, fine);
      } catch {
        this.unavailable();
      }
    }
    this.emit();
  }
  run() {
    if (this.running) return this.running;
    this.passController = new AbortController();
    const signal = AbortSignal.any([this.passController.signal, this.lifetime.signal]);
    this.lastSuccess = performance.now();
    this.watch();
    this.running = this.scan(signal).finally(() => {
      clearTimeout(this.watchdog);
      this.running = undefined;
    });
    return this.running;
  }
  private async scan(signal: AbortSignal) {
    this.emit(true);
    try {
      this.cache ??= await this.open();
    } catch {
      this.unavailable();
    }
    if (signal.aborted) {
      if (this.lifetime.signal.aborted) this.cache?.close();
      return;
    }
    const indexing = this.reader
      .surfaceIndex(
        signal,
        (r) => this.index(r, signal),
        () => this.focus,
      )
      .catch((e) => {
        if (!signal.aborted) this.fail(e);
      })
      .finally(() => {
        this.state.indexing = false;
        this.wake?.();
        this.emit(true);
      });
    while (!signal.aborted && (this.state.indexing || this.queue.size)) {
      if (this.busy || this.state.paused || !this.queue.size) {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
        this.wake = undefined;
        continue;
      }
      // Overlap file I/O, native decoding and cache writes under a small
      // bound. Interactive input preempts every background slot. Native
      // decoding has its own single gate, so this never fans out a CPU scan.
      const jobs: Promise<void>[] = [];
      const limit = { slow: 1, normal: 2, fast: 3 }[this.state.pace];
      while (
        jobs.length < limit &&
        this.queue.size &&
        !this.busy &&
        !this.state.paused &&
        !signal.aborted
      )
        jobs.push(this.step());
      const started = performance.now();
      await Promise.all(jobs);
      if (this.queue.size && !signal.aborted) {
        const ms =
          { slow: 250, normal: 6, fast: 0 }[this.state.pace] - (performance.now() - started);
        if (ms > 0) await sleep(ms);
      }
    }
    await indexing;
    if (signal.aborted) return;
    this.state.finished = true;
    this.emit(true);
    // The owner calls close() when the world session ends. Focus revisits
    // still need the verified checkpoints after background scanning finishes.
  }
}
