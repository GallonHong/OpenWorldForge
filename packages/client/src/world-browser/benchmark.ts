// Coordinator micro-benchmark & injectable A<->B round-trip measurement harness.
// Clearly separates simulated coordinator timing, actual disk read timing, and real viewport pickable receipts.
import { chunkCenterToWorld, locateWorldCoord } from './coords';
import { WorldTileCoordinator } from './tile-coordinator';
import type {
  OverviewBenchmarkMetrics,
  RoundTripMeasureOptions,
  RoundTripMeasureReport,
} from './types';

function computeP95(samples: readonly number[]): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return Number(sorted[idx]!.toFixed(3));
}

function endpointChunks(
  worldSideBlocks: number,
  viewSideChunks: number,
  desiredDistanceBlocks: number,
): {
  aOrigin: [number, number];
  bOrigin: [number, number];
  actualDistanceBlocks: number;
} {
  const maxOriginChunk = Math.max(0, Math.floor(worldSideBlocks / 16) - viewSideChunks);
  const desiredChunkDelta = Math.min(maxOriginChunk, Math.floor(desiredDistanceBlocks / 16));
  return {
    aOrigin: [0, 0],
    bOrigin: [desiredChunkDelta, 0],
    actualDistanceBlocks: desiredChunkDelta * 16,
  };
}

/**
 * Synchronous coordinator-only micro-benchmark over two separated viewpoints (A <-> B)
 * so that `2 * viewSideChunks^2` tiles genuinely exceed a 48-tile LRU budget and force eviction.
 * Real disk reads and WebView2/WebGL pickable receipts are explicitly reported as unmeasured (`null`).
 */
export function runCoordinatorMicroBenchmark(
  worldSideBlocks: number,
  viewSideChunks = 6,
  cacheBudgetTiles = 48,
  roundTrips = 10,
): OverviewBenchmarkMetrics {
  const coord = new WorldTileCoordinator(
    {
      sourceId: `bench-${worldSideBlocks}`,
      displayName: `协调器微基准 ${worldSideBlocks}²`,
      platform: 'java',
      version: '1.20.1',
      dimension: 'overworld',
      readOnly: true,
    },
    cacheBudgetTiles,
  );
  const gen = coord.getGeneration();
  const desiredDist =
    worldSideBlocks >= 2048 ? 2048 : Math.max(0, worldSideBlocks - viewSideChunks * 16);
  const { aOrigin, bOrigin, actualDistanceBlocks } = endpointChunks(
    worldSideBlocks,
    viewSideChunks,
    desiredDist,
  );

  const loadView = (origin: [number, number]) => {
    for (let dx = 0; dx < viewSideChunks; dx++) {
      for (let dz = 0; dz < viewSideChunks; dz++) {
        const cx = origin[0] + dx;
        const cz = origin[1] + dz;
        const [wx, wz] = chunkCenterToWorld(cx, cz);
        locateWorldCoord(wx, wz);
        coord.ingestTileResponse(gen, cx, cz, 'loaded');
      }
    }
  };

  const t0 = performance.now();
  loadView(aOrigin);
  const simulatedFirstViewMs = Number((performance.now() - t0).toFixed(3));

  const tripLatenciesMs: number[] = [];
  const tTrips = performance.now();
  for (let i = 0; i < roundTrips; i++) {
    const tripStart = performance.now();
    loadView(bOrigin);
    loadView(aOrigin);
    tripLatenciesMs.push(Number((performance.now() - tripStart).toFixed(3)));
  }
  const roundTrip10Ms = Number((performance.now() - tTrips).toFixed(3));

  return {
    benchmarkKind: 'coordinator_microbenchmark',
    worldSideBlocks,
    viewSideChunks,
    cacheBudgetTiles,
    endpointDistanceBlocks: actualDistanceBlocks,
    roundTrips,
    firstPickableMs: null,
    simulatedFirstViewMs,
    roundTrip10Ms,
    diskReadMs: null,
    realViewportPickableMs: null,
    cachePeakTiles: coord.getCachePeak(),
    evictionCount: coord.getEvictionCount(),
    tripLatenciesMs,
    p95TripMs: computeP95(tripLatenciesMs),
    unmeasuredMetrics: ['diskReadMs', 'realViewportPickableMs', 'firstPickableMs'],
    readOnly: true,
  };
}

/** Compatibility alias pointing at the corrected coordinator micro-benchmark. */
export const runOverviewBenchmark = runCoordinatorMicroBenchmark;

/**
 * Injectable async round-trip measurement entry allowing real disk loaders and
 * viewport pickable completion receipts to be measured separately from coordinator overhead.
 */
export async function measureOverviewRoundTrip(
  options: RoundTripMeasureOptions,
): Promise<RoundTripMeasureReport> {
  const viewSideChunks = options.viewSideChunks ?? 6;
  const cacheBudgetTiles = options.cacheBudgetTiles ?? 48;
  const roundTrips = options.roundTrips ?? 10;
  const desiredDist =
    options.endpointDistanceBlocks ??
    (options.worldSideBlocks >= 2048
      ? 2048
      : Math.max(0, options.worldSideBlocks - viewSideChunks * 16));
  const { aOrigin, bOrigin, actualDistanceBlocks } = endpointChunks(
    options.worldSideBlocks,
    viewSideChunks,
    desiredDist,
  );

  const coord = new WorldTileCoordinator(
    {
      sourceId: `measure-${options.worldSideBlocks}`,
      displayName: `往返测量 ${options.worldSideBlocks}²`,
      platform: 'java',
      version: '1.20.1',
      dimension: 'overworld',
      readOnly: true,
    },
    cacheBudgetTiles,
  );
  const controller = new AbortController();
  let diskReadAccum = 0;
  let hasDiskRead = false;
  let viewportAccum = 0;
  let hasViewportReceipt = false;
  let coordAccum = 0;
  let firstPickableMs: number | null = null;
  let cancelled = false;
  let completedTrips = 0;
  const tripLatenciesMs: number[] = [];

  const loadEndpoint = async (origin: [number, number], endpoint: 'A' | 'B', tripIndex: number) => {
    const gen = coord.getGeneration();
    let loaded = 0;
    for (let dx = 0; dx < viewSideChunks; dx++) {
      for (let dz = 0; dz < viewSideChunks; dz++) {
        if (controller.signal.aborted) {
          cancelled = true;
          return;
        }
        const cx = origin[0] + dx;
        const cz = origin[1] + dz;
        const [wx, wz] = chunkCenterToWorld(cx, cz);
        locateWorldCoord(wx, wz);
        let status: 'loaded' | 'ungenerated' | 'corrupted' | 'evicted' = 'loaded';
        let diagnostic: string | undefined;
        if (options.loadTile) {
          const r = await options.loadTile(cx, cz, controller.signal);
          status = r.status;
          diagnostic = r.diagnostic;
          if (typeof r.diskReadMs === 'number') {
            diskReadAccum += r.diskReadMs;
            hasDiskRead = true;
          }
        }
        const tc0 = performance.now();
        const ingest = coord.ingestTileResponse(gen, cx, cz, status, diagnostic);
        coordAccum += performance.now() - tc0;
        if (ingest.accepted) loaded += 1;
      }
    }
    if (options.onViewportPickable && !cancelled) {
      const vpMs = await options.onViewportPickable(endpoint, tripIndex, loaded);
      viewportAccum += vpMs;
      hasViewportReceipt = true;
      if (firstPickableMs === null) firstPickableMs = Number(vpMs.toFixed(3));
    }
  };

  const tFirst = performance.now();
  await loadEndpoint(aOrigin, 'A', 0);
  const simulatedFirstViewMs = Number((performance.now() - tFirst).toFixed(3));

  const tTrips = performance.now();
  for (let i = 0; i < roundTrips; i++) {
    if (options.cancelAfterTrips !== undefined && i >= options.cancelAfterTrips) {
      coord.cancelPending();
      controller.abort();
      cancelled = true;
      break;
    }
    const ts = performance.now();
    await loadEndpoint(bOrigin, 'B', i + 1);
    if (options.forceEvictBetweenTrips) {
      coord.forceEvictAll();
    }
    await loadEndpoint(aOrigin, 'A', i + 1);
    if (cancelled) break;
    tripLatenciesMs.push(Number((performance.now() - ts).toFixed(3)));
    completedTrips += 1;
  }
  const roundTrip10Ms = Number((performance.now() - tTrips).toFixed(3));

  const unmeasuredMetrics: string[] = [];
  if (!hasDiskRead) unmeasuredMetrics.push('diskReadMs');
  if (!hasViewportReceipt) {
    unmeasuredMetrics.push('realViewportPickableMs');
    unmeasuredMetrics.push('firstPickableMs');
  }

  return {
    benchmarkKind: 'injectable_roundtrip',
    worldSideBlocks: options.worldSideBlocks,
    viewSideChunks,
    cacheBudgetTiles,
    endpointDistanceBlocks: actualDistanceBlocks,
    roundTrips,
    completedTrips,
    cancelled,
    firstPickableMs,
    simulatedFirstViewMs,
    simulatedCoordinatorMs: Number(coordAccum.toFixed(3)),
    roundTrip10Ms,
    diskReadMs: hasDiskRead ? Number(diskReadAccum.toFixed(3)) : null,
    realViewportPickableMs: hasViewportReceipt ? Number(viewportAccum.toFixed(3)) : null,
    cachePeakTiles: coord.getCachePeak(),
    evictionCount: coord.getEvictionCount(),
    tripLatenciesMs,
    p95TripMs: computeP95(tripLatenciesMs),
    unmeasuredMetrics,
    readOnly: true,
  };
}
