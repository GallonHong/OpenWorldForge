import { describe, expect, it } from 'vitest';
import {
  chunkCenterToWorld,
  locateWorldCoord,
  measureOverviewRoundTrip,
  runCoordinatorMicroBenchmark,
  runOverviewBenchmark,
  WorldTileCoordinator,
} from './index';

describe('world-browser (P1-25)', () => {
  it('locates -1, 0, 511, 512 accurately across chunk and region boundaries and round-trips 2D/3D', () => {
    expect(locateWorldCoord(-1, -1)).toMatchObject({
      chunkX: -1,
      chunkZ: -1,
      regionX: -1,
      regionZ: -1,
      regionFile: 'r.-1.-1.mca',
    });
    expect(locateWorldCoord(0, 0)).toMatchObject({
      chunkX: 0,
      chunkZ: 0,
      regionX: 0,
      regionZ: 0,
      regionFile: 'r.0.0.mca',
    });
    expect(locateWorldCoord(511, 511)).toMatchObject({
      chunkX: 31,
      chunkZ: 31,
      regionX: 0,
      regionZ: 0,
      regionFile: 'r.0.0.mca',
    });
    expect(locateWorldCoord(512, 512)).toMatchObject({
      chunkX: 32,
      chunkZ: 32,
      regionX: 1,
      regionZ: 1,
      regionFile: 'r.1.1.mca',
    });
    const [wx, wz] = chunkCenterToWorld(-1, 32);
    expect(locateWorldCoord(wx, wz).chunkX).toBe(-1);
    expect(locateWorldCoord(wx, wz).chunkZ).toBe(32);
  });

  it('distinguishes corrupted vs ungenerated tiles, discards stale responses, and bounds cache', () => {
    const coord = new WorldTileCoordinator(
      {
        sourceId: 'src-a',
        displayName: '测试主世界 A',
        platform: 'java',
        version: '1.20.1',
        dimension: 'overworld',
        readOnly: true,
      },
      4,
    );
    const genA = coord.getGeneration();
    expect(coord.ingestTileResponse(genA, 0, 0, 'loaded').accepted).toBe(true);
    expect(coord.ingestTileResponse(genA, 1, 0, 'ungenerated').record?.status).toBe('ungenerated');
    expect(
      coord.ingestTileResponse(genA, 2, 0, 'corrupted', 'checksum_mismatch').record?.status,
    ).toBe('corrupted');
    expect(coord.getTile(1, 0)?.status).toBe('ungenerated');
    expect(coord.getTile(2, 0)?.diagnostic).toBe('checksum_mismatch');

    // LRU cap respected.
    coord.ingestTileResponse(genA, 3, 0, 'loaded');
    coord.ingestTileResponse(genA, 4, 0, 'loaded');
    expect(coord.getCachePeak()).toBe(4);
    expect(coord.getCacheSize()).toBe(4);

    // Switch source -> old response rejected as stale.
    coord.switchSource({
      sourceId: 'src-b',
      displayName: '测试主世界 B',
      platform: 'mcworld',
      version: '1.20.0',
      dimension: 'overworld',
      readOnly: true,
    });
    const stale = coord.ingestTileResponse(genA, 0, 0, 'loaded');
    expect(stale.accepted).toBe(false);
    expect(stale.discardedReason).toBe('stale_generation');
    expect(coord.getDiscardedStaleCount()).toBe(1);
    expect(coord.getTile(0, 0)).toBeUndefined();
  });

  it('benchmarks 1024^2 vs 4096^2 with genuine LRU eviction and marks unwired metrics unmeasured', () => {
    const b1024 = runCoordinatorMicroBenchmark(1024, 6, 48);
    const b4096 = runOverviewBenchmark(4096, 6, 48);
    expect(b1024.benchmarkKind).toBe('coordinator_microbenchmark');
    expect(b4096.benchmarkKind).toBe('coordinator_microbenchmark');
    expect(b1024.readOnly).toBe(true);
    expect(b4096.readOnly).toBe(true);
    expect(b1024.cachePeakTiles).toBe(48);
    expect(b4096.cachePeakTiles).toBe(48);
    expect(b4096.endpointDistanceBlocks).toBe(2048);
    expect(b4096.evictionCount).toBeGreaterThan(0);
    expect(b4096.tripLatenciesMs).toHaveLength(10);
    expect(b4096.firstPickableMs).toBeNull();
    expect(b4096.diskReadMs).toBeNull();
    expect(b4096.unmeasuredMetrics).toEqual(
      expect.arrayContaining(['diskReadMs', 'realViewportPickableMs', 'firstPickableMs']),
    );
  });

  it('supports injectable loaders, pickable receipts, forced eviction, and cancellation across 2048-block round trips', async () => {
    const report = await measureOverviewRoundTrip({
      worldSideBlocks: 4096,
      viewSideChunks: 6,
      cacheBudgetTiles: 48,
      endpointDistanceBlocks: 2048,
      roundTrips: 10,
      forceEvictBetweenTrips: true,
      loadTile: async () => ({ status: 'loaded', diskReadMs: 0.25 }),
      onViewportPickable: async () => 1.5,
    });
    expect(report.benchmarkKind).toBe('injectable_roundtrip');
    expect(report.cancelled).toBe(false);
    expect(report.completedTrips).toBe(10);
    expect(report.endpointDistanceBlocks).toBe(2048);
    expect(report.evictionCount).toBeGreaterThan(0);
    expect(report.cachePeakTiles).toBeLessThanOrEqual(48);
    expect(report.diskReadMs).toBeGreaterThan(0);
    expect(report.realViewportPickableMs).toBeGreaterThan(0);
    expect(report.firstPickableMs).toBe(1.5);
    expect(report.unmeasuredMetrics).toEqual([]);

    const cancelled = await measureOverviewRoundTrip({
      worldSideBlocks: 4096,
      viewSideChunks: 6,
      cacheBudgetTiles: 48,
      roundTrips: 10,
      cancelAfterTrips: 3,
    });
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.completedTrips).toBe(3);
    expect(cancelled.unmeasuredMetrics).toEqual(
      expect.arrayContaining(['diskReadMs', 'realViewportPickableMs']),
    );
  });
});
