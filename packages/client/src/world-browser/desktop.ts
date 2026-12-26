import { invoke, isTauri } from '@tauri-apps/api/core';
import { parsePreview, type VoxelPreview } from '../voxels';
import { chunkKey, locateWorldCoord } from './coords';
import { WorldTileCoordinator } from './tile-coordinator';
import { openWorldSource, type WorldSource } from './source';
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
  private constructor(
    readonly source: WorldSource,
    private opened: Opened,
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
    return new DesktopWorld(source, opened);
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
    return { center: [x, z], tiles: [...this.tiles.values()], preview, meshError: reply.meshError };
  }
}
