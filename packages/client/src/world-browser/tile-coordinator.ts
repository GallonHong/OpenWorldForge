// Read-only tile request coordinator with generation-based stale response rejection and LRU budget.
import { chunkKey } from './coords';
import type {
  ChunkTileRecord,
  ChunkTileStatus,
  TileLoadResult,
  WorldBookmark,
  WorldSourceDescriptor,
} from './types';

export class WorldTileCoordinator {
  private source: WorldSourceDescriptor;
  private generation = 1;
  private readonly cacheBudget: number;
  private readonly cache = new Map<string, ChunkTileRecord>();
  private readonly bookmarks: WorldBookmark[] = [];
  private cachePeak = 0;
  private evictions = 0;
  private discardedStale = 0;
  private cancelledCount = 0;

  constructor(source: WorldSourceDescriptor, cacheBudget = 64) {
    this.source = source;
    this.cacheBudget = Math.max(4, cacheBudget);
  }

  getSource(): WorldSourceDescriptor {
    return this.source;
  }

  getGeneration(): number {
    return this.generation;
  }

  residentKeys(): string[] {
    return [...this.cache.keys()];
  }

  getCacheSize(): number {
    return this.cache.size;
  }

  getCachePeak(): number {
    return this.cachePeak;
  }

  getEvictionCount(): number {
    return this.evictions;
  }

  forceEvictAll(): number {
    const count = this.cache.size;
    this.cache.clear();
    this.evictions += count;
    return count;
  }

  getDiscardedStaleCount(): number {
    return this.discardedStale;
  }

  getCancelledCount(): number {
    return this.cancelledCount;
  }

  switchSource(next: WorldSourceDescriptor): number {
    this.source = next;
    this.generation += 1;
    this.cache.clear();
    return this.generation;
  }

  cancelPending(): number {
    this.generation += 1;
    this.cancelledCount += 1;
    return this.generation;
  }

  addBookmark(bookmark: WorldBookmark): void {
    this.bookmarks.push(bookmark);
  }

  listBookmarks(): readonly WorldBookmark[] {
    return this.bookmarks;
  }

  getTile(chunkX: number, chunkZ: number): ChunkTileRecord | undefined {
    const k = chunkKey(chunkX, chunkZ);
    const hit = this.cache.get(k);
    if (!hit) return undefined;
    // Refresh LRU order.
    this.cache.delete(k);
    this.cache.set(k, hit);
    return hit;
  }

  ingestTileResponse(
    requestGeneration: number,
    chunkX: number,
    chunkZ: number,
    status: ChunkTileStatus,
    diagnostic?: string,
  ): TileLoadResult {
    if (requestGeneration !== this.generation) {
      this.discardedStale += 1;
      return { accepted: false, discardedReason: 'stale_generation' };
    }
    const key = chunkKey(chunkX, chunkZ);
    const record: ChunkTileRecord = {
      chunkX,
      chunkZ,
      key,
      status,
      generation: requestGeneration,
      ...(diagnostic ? { diagnostic } : {}),
    };
    this.cache.delete(key);
    this.cache.set(key, record);
    while (this.cache.size > this.cacheBudget) {
      const oldest = this.cache.keys().next().value!;
      this.cache.delete(oldest);
      this.evictions += 1;
    }
    this.cachePeak = Math.max(this.cachePeak, this.cache.size);
    return { accepted: true, record };
  }
}
