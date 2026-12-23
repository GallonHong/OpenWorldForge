// P1-25 types for read-only world browser, tile coordinates, LRU cache, and overview benchmarks.
export type WorldSourcePlatform = 'java' | 'bedrock_dir' | 'mcworld';

export type ChunkTileStatus = 'loaded' | 'ungenerated' | 'corrupted' | 'evicted';

export interface WorldTileCoord {
  readonly worldX: number;
  readonly worldZ: number;
  readonly chunkX: number;
  readonly chunkZ: number;
  readonly regionX: number;
  readonly regionZ: number;
  readonly regionFile: string;
}

export interface ChunkTileRecord {
  readonly chunkX: number;
  readonly chunkZ: number;
  readonly key: string;
  readonly status: ChunkTileStatus;
  readonly generation: number;
  readonly diagnostic?: string;
}

export interface WorldSourceDescriptor {
  readonly sourceId: string;
  readonly displayName: string;
  readonly platform: WorldSourcePlatform;
  readonly version: string;
  readonly dimension: 'overworld' | 'nether' | 'end';
  readonly readOnly: true;
}

export interface WorldBookmark {
  readonly id: string;
  readonly label: string;
  readonly worldX: number;
  readonly worldZ: number;
}

export interface TileLoadResult {
  readonly accepted: boolean;
  readonly discardedReason?: 'stale_generation' | 'cancelled';
  readonly record?: ChunkTileRecord;
}

export interface OverviewBenchmarkMetrics {
  readonly worldSideBlocks: number;
  readonly viewSideChunks: number;
  readonly cacheBudgetTiles: number;
  readonly firstPickableMs: number;
  readonly roundTrip10Ms: number;
  readonly cachePeakTiles: number;
  readonly readOnly: true;
}
