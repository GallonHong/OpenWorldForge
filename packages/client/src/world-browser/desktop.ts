import { invoke, isTauri } from '@tauri-apps/api/core';
import { parsePreview, type VoxelPreview } from '../voxels';
import { chunkKey, locateWorldCoord } from './coords';
import { WorldMetrics } from './world-metrics';
import { WorldTileCoordinator } from './tile-coordinator';
import {
  outsideWindow,
  selectionSize,
  validateExtraction,
  validateObservation,
  type ObservedWindow,
  type Extracted,
  type ExtractionSelection,
  type ExtractionBox,
  type WorldExtraction,
  type WindowBookmark,
} from './extraction';
import { digest, openWorldSource, sourceLimits, type WorldSource } from './source';
import type { ChunkTileStatus } from './types';
import type { SurfaceRegion, WorldChunkRead } from './source-java';
export type { SurfaceRegion } from './source-java';

type Coord = [number, number];
type Opened = { token: number; regions: Coord[]; dimensions: number[]; indexBytes: number };
interface WireTile {
  chunkX: number;
  chunkZ: number;
  status: Exclude<ChunkTileStatus, 'evicted'>;
  diagnostic: string | null;
  top: number[];
  openY?: number[];
  ids: number[];
  bands?: number[];
}
interface Reply {
  token: number;
  generation: number;
  tiles: WireTile[];
  palette: string[];
  preview?: unknown;
  meshError?: string;
  extraction?: { Ok: Extracted } | { Err: string };
  observation?: { Ok: ObservedWindow } | { Err: string };
}
export interface BrowserTile {
  chunkX: number;
  chunkZ: number;
  status: ChunkTileStatus;
  diagnostic?: string;
  top: number[];
  openY?: number[];
  blocks: string[];
  bands?: Int32Array;
  profilePalette?: readonly string[];
}
export interface BrowserView {
  center: Coord;
  meshY?: number;
  tiles: BrowserTile[];
  preview?: VoxelPreview;
  meshError?: string;
}
let sequence = 0;
function nextGeneration() {
  sequence = Math.max(Date.now() * 1000, sequence + 1);
  return sequence;
}
export function frame(meta: unknown, payload: Uint8Array[]) {
  const header = new TextEncoder().encode(JSON.stringify(meta));
  if (header.length > 256 * 1024) throw new Error('世界请求清单超过 256 KiB');
  const bytes = new Uint8Array(4 + header.length + payload.reduce((n, p) => n + p.length, 0));
  new DataView(bytes.buffer).setUint32(0, header.length, true);
  bytes.set(header, 4);
  let start = 4 + header.length;
  for (const part of payload) {
    bytes.set(part, start);
    start += part.length;
  }
  return bytes;
}
/** Bind the exact surveyed Java records, including absent and corrupt slots. */
export const comparisonDigest = (chunks: readonly WorldChunkRead[]) =>
  digest(
    frame(
      chunks.map((r) => [r.chunk, r.status, r.record?.length ?? 0]),
      chunks.map((r) => r.record ?? new Uint8Array()),
    ),
  );

async function request<T>(
  name: string,
  generation: number,
  bytes: Uint8Array,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  const cancel = () => {
    void invoke(name === 'world_surface' ? 'world_surface_cancel' : 'world_cancel', {
      generation,
    }).catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const result = await invoke<T>(name, bytes);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

// Compression is only an IPC optimisation. Probe the first 32 KiB of
// each large part so compressed tables do not pay for a second full pass.
export async function compressedDbPart(raw: Uint8Array, signal: AbortSignal) {
  signal.throwIfAborted();
  if (
    raw.length < 128 * 1024 ||
    raw.length > sourceLimits.dbPart ||
    typeof CompressionStream === 'undefined'
  )
    return;
  const pack = async (bytes: Uint8Array) => {
    const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        controller.enqueue(bytes as Uint8Array<ArrayBuffer>);
        controller.close();
      },
    });
    const compressed = input.pipeThrough(new CompressionStream('deflate'), { signal });
    const result = new Uint8Array(await new Response(compressed).arrayBuffer());
    signal.throwIfAborted();
    return result;
  };
  try {
    const sample = raw.subarray(0, 32768);
    if ((await pack(sample)).length >= sample.length * 0.8) return;
    const body = await pack(raw);
    return body.length < raw.length * 0.85 ? body : undefined;
  } catch {
    signal.throwIfAborted();
    // Older engines may not support compression. Decide on an uncompressed
    // transfer here, before starting the first and only IPC for this part.
    return;
  }
}

export const tileBudget = 64;

// Probe a bounded neighbourhood on every pull so a distant jump can pre-empt
// the queue even while a large world is being indexed. Keep one FIFO turn in four.
export function* surfaceOrder(regions: readonly Coord[], focus?: () => readonly [number, number]) {
  const pending = new Map(regions.map((r) => [chunkKey(...r), r]));
  let step = 0;
  for (const fifo of regions) {
    const first = chunkKey(...fifo);
    while (pending.has(first)) {
      let key = first;
      if (focus && step % 4 !== 3) {
        const [x, z] = focus();
        const a = Math.floor(x / 512),
          b = Math.floor(z / 512);
        let best = Infinity;
        for (let rx = a - 1; rx <= a + 1; rx++)
          for (let rz = b - 1; rz <= b + 1; rz++) {
            const id = chunkKey(rx, rz);
            const d = (rx * 512 + 255.5 - x) ** 2 + (rz * 512 + 255.5 - z) ** 2;
            if (d < best && pending.has(id)) {
              best = d;
              key = id;
            }
          }
      }
      const r = pending.get(key)!;
      pending.delete(key);
      step++;
      yield r;
    }
  }
}
export class DesktopWorld {
  private cache: WorldTileCoordinator;
  private tiles = new Map<string, BrowserTile>();
  private closed = false;
  private readonly closing = new AbortController();
  private published?: { view: BrowserView; generation: number };
  private constructor(
    readonly source: WorldSource,
    private opened: Opened,
    private files: readonly File[],
    readonly metrics: WorldMetrics,
  ) {
    this.cache = new WorldTileCoordinator(source.descriptor, tileBudget);
  }
  static async open(files: readonly File[], signal: AbortSignal, progress: (text: string) => void) {
    const metrics = new WorldMetrics();
    if (!isTauri()) throw new Error('读取完整世界需要桌面版，网页预览不会打开存档');
    const generation = nextGeneration();
    let staged = false;
    const send = (
      name: string,
      data?: Uint8Array,
      range?: [number, number] | [number, number, number, 'zlib'],
    ) =>
      request<Opened | null>(
        'world_db_stage',
        generation,
        frame([generation, name, ...(range ?? [])], data ? [data] : []),
        signal,
      );
    try {
      const source = await openWorldSource(files, signal, progress, async (name, data) => {
        if (!staged) {
          staged = true;
          await send('!begin');
        }
        if (data.length === 0) return void (await send(name, data));
        for (let start = 0; start < data.length; start += sourceLimits.dbPart) {
          const raw = data.subarray(start, start + sourceLimits.dbPart);
          const packed = await compressedDbPart(raw, signal);
          signal.throwIfAborted();
          if (packed) await send(name, packed, [start, data.length, raw.length, 'zlib']);
          else
            await send(
              name,
              raw,
              data.length <= sourceLimits.dbPart ? undefined : [start, data.length],
            );
        }
      });
      const db = source.dbFiles;
      const entries = [...(db ?? [])];
      progress(db ? '正在核对基岩索引和日志…' : '正在准备主世界区域索引…');
      const bytes = frame(
        { generation, bedrock: !!db, files: entries.map(([name, value]) => [name, value.length]) },
        entries.map(([, value]) => value),
      );
      const opened = source.stagedDb
        ? await send('!commit')
        : await request<Opened>('world_open', generation, bytes, signal);
      if (!opened || opened.token !== generation) throw new Error('只读来源已过期');
      staged = false;
      if (db) {
        source.regions = opened.regions;
        source.dimensions = [
          ...new Set([
            'overworld',
            ...opened.dimensions.map((d) => ['overworld', 'nether', 'end'][d] ?? '维度 ' + d),
          ]),
        ];
        db.clear(); // Rust now owns a bounded, immutable index.
      }
      metrics.opened();
      return new DesktopWorld(source, opened, Array.from(files), metrics);
    } finally {
      if (staged)
        await invoke('world_db_stage', frame([generation, '!discard'], [])).catch(() => {});
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.closing.abort();
    this.cache.cancelPending();
    this.tiles.clear();
    void invoke('world_close', { token: this.opened.token }).catch(() => {});
  }
  stats() {
    return {
      ...this.source.cacheStats(),
      tiles: this.cache.getCacheSize(),
      tilePeak: this.cache.getCachePeak(),
      tileEvictions: this.cache.getEvictionCount(),
      indexBytes: this.opened.indexBytes,
    };
  }
  /** Only the exact, foreground window can become an editor source. */
  editorKey(view: BrowserView): [number, number] {
    if (this.closed || this.published?.view !== view)
      throw new Error('定位已改变，请重新读取当前位置');
    return [this.opened.token, this.published.generation];
  }
  get sourceFiles(): readonly File[] {
    return this.files;
  }
  async surfaceIndex(
    signal: AbortSignal,
    onRegion?: (region: SurfaceRegion) => void | Promise<void>,
    focus?: () => readonly [number, number],
  ): Promise<SurfaceRegion[]> {
    const s = AbortSignal.any([signal, this.closing.signal]);
    s.throwIfAborted();
    const result: SurfaceRegion[] = [];
    const add = async (region: SurfaceRegion) => {
      s.throwIfAborted();
      result.push(region);
      await onRegion?.(region);
      s.throwIfAborted();
    };
    if (this.source.descriptor.platform === 'java') {
      for (const region of surfaceOrder(this.source.regions, focus))
        await add(await this.source.inspectRegion(region, s));
    } else {
      const coords = await invoke<Coord[]>('world_surface_index', { token: this.opened.token });
      const groups = new Map<string, SurfaceRegion>();
      for (const at of coords) {
        const region: Coord = [Math.floor(at[0] / 32), Math.floor(at[1] / 32)];
        const key = chunkKey(...region);
        let group = groups.get(key);
        if (!group) {
          group = { region, chunks: [], fingerprint: this.source.descriptor.sourceId };
          groups.set(key, group);
        }
        group.chunks.push(at);
      }
      for (const region of surfaceOrder(
        Array.from(groups.values(), (g) => g.region),
        focus,
      ))
        await add(groups.get(chunkKey(...region))!);
    }
    s.throwIfAborted();
    return result;
  }

  async verifySurfaceRegion(region: SurfaceRegion, signal: AbortSignal): Promise<boolean> {
    const s = AbortSignal.any([signal, this.closing.signal]);
    s.throwIfAborted();
    const fresh = await openWorldSource(this.files, s);
    const fingerprint =
      fresh.descriptor.platform === 'java'
        ? (await fresh.inspectRegion(region.region, s)).fingerprint
        : fresh.descriptor.sourceId;
    s.throwIfAborted();
    return fingerprint === region.fingerprint;
  }

  async scanWindow(
    x: number,
    z: number,
    signal: AbortSignal,
    profile = false,
  ): Promise<BrowserTile[]> {
    const s = AbortSignal.any([signal, this.closing.signal]);
    s.throwIfAborted();
    const { tiles } = await this.readTiles(x, z, false, s, true, undefined, false, profile);
    return tiles;
  }

  private async readTiles(
    x: number,
    z: number,
    mesh: boolean,
    signal: AbortSignal,
    background: boolean,
    meshY?: number,
    keepOnEmpty = false,
    profile = false,
  ) {
    if (this.closed) throw new Error('只读浏览已结束');
    if (
      ![x, z].every(
        (n) => Number.isInteger(n) && Math.abs(n) <= (background ? 30_000_015 : 29_999_984),
      )
    )
      throw new Error('地图坐标超出范围');
    // The last 3x3 group can straddle the outermost playable chunk.
    if (background) {
      x = Math.max(x, -30_000_000);
      z = Math.max(z, -30_000_000);
    }
    if (
      meshY !== undefined &&
      (!mesh || !Number.isInteger(meshY) || meshY < -2147483648 || meshY > 2147483647)
    )
      throw new Error('三维剖层高度无效');
    const localGeneration = background ? undefined : this.cache.cancelPending();
    const generation = nextGeneration();
    const { chunkX, chunkZ } = locateWorldCoord(x, z);
    const chunks =
      this.source.descriptor.platform === 'java'
        ? await (background ? this.source.scanRecords : this.source.readWindow)(x, z, signal)
        : [];
    signal.throwIfAborted();
    const present = chunks.filter((r) => r.status !== 'ungenerated');
    const bytes = frame(
      {
        generation,
        token: this.opened.token,
        center: [chunkX, chunkZ],
        mesh,
        meshY,
        keepOnEmpty: keepOnEmpty || undefined,
        profile: profile || undefined,
        records: present.map((r) => [r.chunk, r.record?.length ?? 0]),
      },
      present.map((r) => r.record ?? new Uint8Array()),
    );
    const reply = await request<Reply>(
      background ? 'world_surface' : 'world_window',
      generation,
      bytes,
      signal,
    );
    if (
      this.closed ||
      (!background && localGeneration !== this.cache.getGeneration()) ||
      reply.token !== this.opened.token ||
      reply.generation !== generation
    )
      throw new Error('只读窗口请求已过期');
    if (reply.tiles.length !== 9 || reply.palette.length > 8192)
      throw new Error('只读窗口响应超出预算');
    const next = reply.tiles.map((tile, i): BrowserTile => {
      const { chunkX: cx, chunkZ: cz, status, top, ids } = tile;
      if (
        cx !== chunkX + (i % 3) - 1 ||
        cz !== chunkZ + Math.floor(i / 3) - 1 ||
        !['loaded', 'ungenerated', 'corrupted', 'unsupported'].includes(status) ||
        top.length !== (status === 'loaded' ? 256 : 0) ||
        (tile.openY !== undefined &&
          (tile.openY.length !== top.length || !tile.openY.every(Number.isInteger))) ||
        ids.length !== top.length ||
        ids.some((id) => !Number.isInteger(id) || typeof reply.palette[id] !== 'string')
      )
        throw new Error('只读区块返回数据无效');
      let bands: Int32Array | undefined;
      if (tile.bands !== undefined) {
        const runs = tile.bands;
        if (
          !profile ||
          status !== 'loaded' ||
          !Array.isArray(runs) ||
          runs.length > 8192 * 4 ||
          runs.length % 4 ||
          runs.some((n) => n !== (n | 0))
        )
          throw new Error('只读分层数据无效');
        const last = new Map<number, number>();
        for (let j = 0; j < runs.length; j += 4) {
          const column = runs[j]!,
            lo = runs[j + 1]!,
            hi = runs[j + 2]!,
            id = runs[j + 3]!;
          if (
            column < 0 ||
            column > 255 ||
            lo > hi ||
            lo <= (last.get(column) ?? -Infinity) ||
            id <= 0 ||
            typeof reply.palette[id] !== 'string'
          )
            throw new Error('只读分层范围无效');
          last.set(column, hi);
        }
        bands = Int32Array.from(runs);
      }
      return {
        chunkX: cx,
        chunkZ: cz,
        status,
        top,
        openY: tile.openY,
        blocks: ids.map((id) => reply.palette[id]!),
        ...(bands && { bands, profilePalette: reply.palette }),
        diagnostic: chunks[i]?.diagnostic ?? tile.diagnostic ?? undefined,
      };
    });
    return { tiles: next, reply, generation, localGeneration, chunks };
  }

  async jump(
    x: number,
    z: number,
    mesh: boolean,
    signal: AbortSignal,
    meshY?: number,
    keepOnEmpty = false,
    onCompared?: (digest: string) => void,
  ): Promise<BrowserView> {
    const start = performance.now();
    const {
      tiles: next,
      reply,
      generation,
      localGeneration,
      chunks,
    } = await this.readTiles(x, z, mesh, signal, false, meshY, keepOnEmpty);
    if (onCompared) onCompared(await comparisonDigest(chunks));
    if (
      this.closed ||
      localGeneration === undefined ||
      localGeneration !== this.cache.getGeneration()
    )
      throw new Error('只读窗口请求已过期');
    signal.throwIfAborted();
    const preview = reply.preview ? parsePreview(reply.preview) : undefined;
    if ((meshY !== undefined || keepOnEmpty) && !preview)
      throw new Error(reply.meshError ?? '当前剖层没有可见面');
    if (preview?.edit) throw new Error('只读预览不能包含编辑会话');
    for (const tile of next) {
      this.cache.ingestTileResponse(
        localGeneration,
        tile.chunkX,
        tile.chunkZ,
        tile.status,
        tile.diagnostic,
      );
      this.tiles.set(chunkKey(tile.chunkX, tile.chunkZ), tile);
    }
    const keys = new Set(this.cache.residentKeys());
    for (const key of this.tiles.keys()) if (!keys.has(key)) this.tiles.delete(key);
    const view: BrowserView = {
      center: [x, z],
      meshY,
      tiles: [...this.tiles.values()],
      preview,
      meshError: reply.meshError,
    };
    this.published = { view, generation };
    this.metrics.ready(start, !!preview);
    return view;
  }

  private async verifyWindow([x, z]: Coord, signal: AbortSignal, selection: ExtractionSelection) {
    selectionSize(selection);
    if (this.closed) throw new Error('只读浏览已结束');
    // Bypass both LRUs. File metadata alone is not evidence of unchanged chunks.
    const fresh = await openWorldSource(this.files, signal);
    const source = fresh.descriptor;
    if (source.sourceId !== this.source.descriptor.sourceId)
      throw new Error('来源快照已变化，请重新选择原存档');
    const java = source.platform === 'java';
    if (java && selection.mode && selection.mode !== 'lossless')
      throw Error('Java 世界仅支持无损模式');
    const chunks = java ? await fresh.readWindow(x, z, signal) : [];
    const present = chunks.filter((r) => r.status !== 'ungenerated');
    const records = present.map((r) => [r.chunk, r.record?.length ?? 0]);
    const parts = present.map((r) => r.record ?? new Uint8Array());
    const { chunkX, chunkZ } = locateWorldCoord(x, z);
    const center: Coord = [chunkX, chunkZ];
    let fingerprint = await digest(
      frame(
        {
          version: 1,
          center,
          records,
          dimension: source.dimension,
          scope: java ? 'java' : 'bedrock',
          content: java ? fresh.levelDigest : source.sourceId,
        },
        parts,
      ),
    );
    let district: [Coord, number][] | undefined;
    if (outsideWindow([x, z], selection)) {
      district = [];
      const [[x0, , z0], [x1, , z1]] = selection.bounds;
      const lo = locateWorldCoord(x0, z0),
        hi = locateWorldCoord(x1, z1);
      // The native reader verifies the original window as an exact byte
      // prefix. Include each additional selected Java chunk exactly once.
      // Bedrock already has a pinned full index verified by sourceId above.
      const extra: Uint8Array[] = [];
      let size = parts.reduce((n, p) => n + p.length, 0);
      if (java) {
        for (let cz = lo.chunkZ; cz <= hi.chunkZ; cz += 3) {
          for (let cx = lo.chunkX; cx <= hi.chunkX; cx += 3) {
            const tiles = await fresh.readWindow((cx + 1) * 16, (cz + 1) * 16, signal);
            for (const tile of tiles) {
              const [tx, tz] = tile.chunk;
              if (
                tx > hi.chunkX ||
                tz > hi.chunkZ ||
                (Math.abs(tx - chunkX) <= 1 && Math.abs(tz - chunkZ) <= 1)
              )
                continue;
              if (tile.status !== 'loaded' || !tile.record)
                throw new Error(
                  `街区补读失败（区块 ${tx}, ${tz}）· ${tile.diagnostic ?? '区块未生成'}`,
                );
              size += tile.record.length;
              if (size > 16 * 1024 * 1024) throw new Error('街区区块记录超过 16 MiB，请缩小选区');
              district.push([tile.chunk, tile.record.length]);
              extra.push(tile.record);
            }
          }
        }
      }
      fingerprint = await digest(
        frame(
          {
            version: 2,
            fingerprint,
            bounds: selection.bounds,
            subtract: selection.subtract,
            district,
          },
          extra,
        ),
      );
      parts.push(...extra);
    }
    if (selection.geometry)
      fingerprint = await digest(
        frame(
          {
            version: 3,
            fingerprint,
            mode: selection.mode,
            geometry: true,
            bounds: selection.bounds,
            subtract: selection.subtract,
          },
          [],
        ),
      );
    signal.throwIfAborted();
    return { fingerprint, records, parts, center, district };
  }

  async verifyBookmark(saved: WindowBookmark, signal: AbortSignal) {
    const { fingerprint } = await this.verifyWindow(saved.center, signal, saved.selection);
    if (this.closed || fingerprint !== saved.fingerprint)
      throw new Error('原窗口内容不匹配，未恢复选区。请重新选择原始世界快照');
    // Matching bytes alone cannot grant extraction rights to a browse-only
    // chunk. Check only the bookmarked area, never an unrelated neighbour.
    if (this.source.descriptor.platform !== 'java') {
      const [[x0, , z0], [x1, , z1]] = saved.selection.bounds;
      const lo = locateWorldCoord(x0, z0),
        hi = locateWorldCoord(x1, z1);
      for (let z = lo.chunkZ; z <= hi.chunkZ; z += 3) {
        for (let x = lo.chunkX; x <= hi.chunkX; x += 3) {
          const tiles = await this.scanWindow(
            Math.min(x + 1, hi.chunkX) * 16,
            Math.min(z + 1, hi.chunkZ) * 16,
            signal,
          );
          for (const tile of tiles) {
            if (
              tile.chunkX < x ||
              tile.chunkZ < z ||
              tile.chunkX > hi.chunkX ||
              tile.chunkZ > hi.chunkZ
            )
              continue;
            if (tile.status !== 'loaded' || tile.diagnostic)
              throw new Error(tile.diagnostic ?? '基岩选区区块未载入，无法恢复');
          }
        }
      }
    }
  }

  private async readSelection(
    view: BrowserView,
    selection: ExtractionSelection,
    signal: AbortSignal,
    observe: boolean,
    expected?: string,
    prepareGroup = false,
  ) {
    selectionSize(selection);
    const published = this.published;
    const local = this.cache.getGeneration();
    const current = () =>
      !this.closed &&
      published?.view === view &&
      this.published === published &&
      this.cache.getGeneration() === local;
    if (!published || !current()) throw new Error('窗口已过期，请刷新后重新选择');
    const { fingerprint, records, parts, center, district } = await this.verifyWindow(
      view.center,
      signal,
      selection,
    );
    if (!current() || (expected && fingerprint !== expected))
      throw new Error('原始来源或窗口已变化，请重新核对');
    const generation = nextGeneration();
    const bytes = frame(
      {
        token: this.opened.token,
        generation,
        center,
        records,
        district,
        ...(prepareGroup ? { prepareGroup: true } : {}),
        mesh: false,
        extract: {
          bounds: selection.bounds,
          subtract: selection.subtract,
          generation: published.generation,
          ...(selection.geometry ? { mode: selection.mode, geometry: true } : {}),
          ...(observe ? { observe: true } : {}),
        },
      },
      parts,
    );
    const reply = await request<Reply>('world_window', generation, bytes, signal);
    if (
      !current() ||
      reply.token !== this.opened.token ||
      reply.generation !== generation ||
      (observe
        ? !reply.observation || !!reply.extraction
        : !reply.extraction || !!reply.observation)
    )
      throw new Error('单栋提取结果已过期');
    return { reply, fingerprint };
  }

  /** Stage only original pages decoded by the native browser. No caller-supplied
   * mask, palette or voxel list is accepted as evidence of a source page. */
  async prepareGroup(
    view: BrowserView,
    bounds: ExtractionBox,
    signal: AbortSignal,
  ): Promise<[number, number, number] | undefined> {
    signal.throwIfAborted();
    const key = this.editorKey(view);
    const selection: ExtractionSelection = {
      bounds,
      subtract: [],
      mode: 'lossless',
      geometry: true,
    };
    if (!outsideWindow(view.center, selection)) return;
    const { reply } = await this.readSelection(view, selection, signal, true, undefined, true);
    signal.throwIfAborted();
    const response = reply.observation!;
    if ('Err' in response) throw new Error(response.Err);
    validateObservation(response.Ok, selection);
    return [...key, reply.generation];
  }

  async observe(view: BrowserView, selection: ExtractionSelection, signal: AbortSignal) {
    const { reply } = await this.readSelection(view, selection, signal, true);
    const response = reply.observation!;
    if ('Err' in response) throw new Error(response.Err);
    validateObservation(response.Ok, selection);
    return response.Ok;
  }

  async extract(
    view: BrowserView,
    selection: ExtractionSelection,
    signal: AbortSignal,
    expected?: string,
  ): Promise<WorldExtraction> {
    const { reply, fingerprint } = await this.readSelection(
      view,
      selection,
      signal,
      false,
      expected,
    );
    const response = reply.extraction!;
    if ('Err' in response) throw new Error(response.Err);
    validateExtraction(response.Ok, selection);
    return {
      ...response.Ok,
      ...(selection.geometry ? { geometry: true } : {}),
      source: { ...this.source.descriptor },
      fingerprint,
      dataVersion: this.source.dataVersion,
    };
  }
}
