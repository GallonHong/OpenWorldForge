// Compares overview viewport behavior on 1024^2 vs 4096^2 worlds under identical cache budget.
import { chunkCenterToWorld, locateWorldCoord } from './coords';
import { WorldTileCoordinator } from './tile-coordinator';
import type { OverviewBenchmarkMetrics } from './types';

export function runOverviewBenchmark(
  worldSideBlocks: number,
  viewSideChunks = 6,
  cacheBudgetTiles = 48,
): OverviewBenchmarkMetrics {
  const coord = new WorldTileCoordinator(
    {
      sourceId: `bench-${worldSideBlocks}`,
      displayName: `基准 ${worldSideBlocks}²`,
      platform: 'java',
      version: '1.20.1',
      dimension: 'overworld',
      readOnly: true,
    },
    cacheBudgetTiles,
  );
  const gen = coord.getGeneration();
  const maxChunk = Math.floor(worldSideBlocks / 16) - 1;

  const t0 = performance.now();
  for (let dx = 0; dx < viewSideChunks; dx++) {
    for (let dz = 0; dz < viewSideChunks; dz++) {
      coord.ingestTileResponse(gen, dx, dz, 'loaded');
    }
  }
  const firstPickableMs = Number((performance.now() - t0).toFixed(3));

  const t1 = performance.now();
  for (let i = 0; i < 10; i++) {
    const cx = Math.min(maxChunk, Math.floor((i * maxChunk) / 10));
    const cz = Math.min(maxChunk, Math.floor(((9 - i) * maxChunk) / 10));
    const [wx, wz] = chunkCenterToWorld(cx, cz);
    locateWorldCoord(wx, wz);
    coord.ingestTileResponse(
      gen,
      cx,
      cz,
      i === 5 ? 'corrupted' : i === 7 ? 'ungenerated' : 'loaded',
    );
  }
  const roundTrip10Ms = Number((performance.now() - t1).toFixed(3));

  return {
    worldSideBlocks,
    viewSideChunks,
    cacheBudgetTiles,
    firstPickableMs,
    roundTrip10Ms,
    cachePeakTiles: coord.getCachePeak(),
    readOnly: true,
  };
}
