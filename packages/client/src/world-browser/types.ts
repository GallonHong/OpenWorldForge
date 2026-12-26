// P1-25 types for read-only world browser, tile coordinates, LRU cache, and overview benchmarks.
export type WorldSourcePlatform = 'java' | 'bedrock_dir' | 'mcworld';

export type ChunkTileStatus = 'loaded' | 'ungenerated' | 'corrupted' | 'unsupported' | 'evicted';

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
  readonly benchmarkKind: 'coordinator_microbenchmark';
  readonly worldSideBlocks: number;
  readonly viewSideChunks: number;
  readonly cacheBudgetTiles: number;
  readonly endpointDistanceBlocks: number;
  readonly roundTrips: number;
  readonly firstPickableMs: number | null;
  readonly simulatedFirstViewMs: number;
  readonly roundTrip10Ms: number;
  readonly diskReadMs: number | null;
  readonly realViewportPickableMs: number | null;
  readonly cachePeakTiles: number;
  readonly evictionCount: number;
  readonly tripLatenciesMs: readonly number[];
  readonly p95TripMs: number;
  readonly unmeasuredMetrics: readonly string[];
  readonly readOnly: true;
}

export interface RoundTripMeasureOptions {
  readonly worldSideBlocks: number;
  readonly viewSideChunks?: number;
  readonly cacheBudgetTiles?: number;
  readonly roundTrips?: number;
  readonly endpointDistanceBlocks?: number;
  readonly cancelAfterTrips?: number;
  readonly forceEvictBetweenTrips?: boolean;
  readonly loadTile?: (
    chunkX: number,
    chunkZ: number,
    signal: AbortSignal,
  ) => Promise<{
    status: ChunkTileStatus;
    diskReadMs?: number;
    diagnostic?: string;
  }>;
  readonly onViewportPickable?: (
    endpoint: 'A' | 'B',
    tripIndex: number,
    visibleCount: number,
  ) => Promise<number>;
}

export interface RoundTripMeasureReport extends Omit<OverviewBenchmarkMetrics, 'benchmarkKind'> {
  readonly benchmarkKind: 'injectable_roundtrip';
  readonly cancelled: boolean;
  readonly completedTrips: number;
  readonly simulatedCoordinatorMs: number;
}
