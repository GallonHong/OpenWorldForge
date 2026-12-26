import { invoke, isTauri } from '@tauri-apps/api/core';
import { parsePreview, type VoxelPreview } from '../voxels';
import { chunkKey, locateWorldCoord } from './coords';
import { WorldTileCoordinator } from './tile-coordinator';
import {
  outsideWindow,
  selectionSize,
  validateExtraction,
  type Extracted,
  type ExtractionSelection,
  type WorldExtraction,
  type WindowBookmark,
} from './extraction';
import { digest, openWorldSource, type WorldSource } from './source';
import type { ChunkTileStatus } from './types';

type Coord = [number, number];
type Opened = { token: number; regions: Coord[]; dimensions: number[]; indexBytes: number };
interface WireTile {
  chunkX: number;
  chunkZ: number;
  status: Exclude<ChunkTileStatus, 'evicted'>;
  diagnostic: string | null;
  top: number[];
  ids: number[];
}
interface Reply {
  token: number;
  generation: number;
  tiles: WireTile[];
  palette: string[];
  preview?: unknown;
  meshError?: string;
  extraction?: { Ok: Extracted } | { Err: string };
}
export interface BrowserTile {
  chunkX: number;
  chunkZ: number;
  status: ChunkTileStatus;
  diagnostic?: string;
  top: number[];
  blocks: string[];
}
export interface BrowserView {
  center: Coord;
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
async function request<T>(
  name: string,
  generation: number,
  bytes: Uint8Array,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  const cancel = () => {
    void invoke('world_cancel', { generation }).catch(() => {});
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

export const tileBudget = 64;
export class DesktopWorld {
  private cache: WorldTileCoordinator;
  private tiles = new Map<string, BrowserTile>();
  private closed = false;
  private published?: { view: BrowserView; generation: number };
  private constructor(
    readonly source: WorldSource,
    private opened: Opened,
    private files: readonly File[],
  ) {
    this.cache = new WorldTileCoordinator(source.descriptor, tileBudget);
  }
  static async open(files: readonly File[], signal: AbortSignal, progress: (text: string) => void) {
    if (!isTauri()) throw new Error('读取完整世界需要桌面版，网页预览不会打开存档');
    const source = await openWorldSource(files, signal, progress);
    const generation = nextGeneration();
    const db = source.dbFiles;
    const entries = [...(db ?? [])];
    progress(db ? '正在核对基岩索引和日志…' : '正在准备主世界区域索引…');
    const bytes = frame(
      { generation, bedrock: !!db, files: entries.map(([name, value]) => [name, value.length]) },
      entries.map(([, value]) => value),
    );
    const opened = await request<Opened>('world_open', generation, bytes, signal);
    if (opened.token !== generation) throw new Error('只读来源已过期');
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
    return new DesktopWorld(source, opened, Array.from(files));
  }
  close() {
    if (this.closed) return;
    this.closed = true;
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
  async jump(x: number, z: number, mesh: boolean, signal: AbortSignal): Promise<BrowserView> {
    if (this.closed) throw new Error('只读浏览已结束');
    if (![x, z].every((n) => Number.isInteger(n) && Math.abs(n) <= 29_999_984))
      throw new Error('地图坐标超出范围');
    const localGeneration = this.cache.cancelPending();
    const generation = nextGeneration();
    const { chunkX, chunkZ } = locateWorldCoord(x, z);
    const chunks =
      this.source.descriptor.platform === 'java' ? await this.source.readWindow(x, z, signal) : [];
    signal.throwIfAborted();
    const present = chunks.filter((r) => r.status !== 'ungenerated');
    const bytes = frame(
      {
        generation,
        token: this.opened.token,
        center: [chunkX, chunkZ],
        mesh,
        records: present.map((r) => [r.chunk, r.record?.length ?? 0]),
      },
      present.map((r) => r.record ?? new Uint8Array()),
    );
    const reply = await request<Reply>('world_window', generation, bytes, signal);
    if (
      this.closed ||
      localGeneration !== this.cache.getGeneration() ||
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
        ids.length !== top.length ||
        ids.some((id) => !Number.isInteger(id) || typeof reply.palette[id] !== 'string')
      )
        throw new Error('只读区块返回数据无效');
      return {
        chunkX: cx,
        chunkZ: cz,
        status,
        top,
        blocks: ids.map((id) => reply.palette[id]!),
        diagnostic: chunks[i]?.diagnostic ?? tile.diagnostic ?? undefined,
      };
    });
    const preview = reply.preview ? parsePreview(reply.preview) : undefined;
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
      tiles: [...this.tiles.values()],
      preview,
      meshError: reply.meshError,
    };
    this.published = { view, generation };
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
    signal.throwIfAborted();
    return { fingerprint, records, parts, center, district };
  }

  async verifyBookmark(saved: WindowBookmark, signal: AbortSignal) {
    const { fingerprint } = await this.verifyWindow(saved.center, signal, saved.selection);
    if (this.closed || fingerprint !== saved.fingerprint)
      throw new Error('原窗口内容不匹配，未恢复选区。请重新选择原始世界快照');
  }

  async extract(
    view: BrowserView,
    selection: ExtractionSelection,
    signal: AbortSignal,
    expected?: string,
  ): Promise<WorldExtraction> {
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
        mesh: false,
        extract: {
          bounds: selection.bounds,
          subtract: selection.subtract,
          generation: published.generation,
        },
      },
      parts,
    );
    const reply = await request<Reply>('world_window', generation, bytes, signal);
    if (
      !current() ||
      reply.token !== this.opened.token ||
      reply.generation !== generation ||
      !reply.extraction
    )
      throw new Error('单栋提取结果已过期');
    if ('Err' in reply.extraction) throw new Error(reply.extraction.Err);
    validateExtraction(reply.extraction.Ok, selection);
    return {
      ...reply.extraction.Ok,
      source: { ...this.source.descriptor },
      fingerprint,
      dataVersion: this.source.dataVersion,
    };
  }
}
