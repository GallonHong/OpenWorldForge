import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, gzipSync } from 'node:zlib';
import { verifyJavaWorld } from '../arnis/verify.mjs';

registerHooks({
  resolve(id, ctx, next) {
    if (id.startsWith('.') && ctx.parentURL?.startsWith('file:')) {
      for (const suffix of ['.ts', '/index.ts']) {
        const url = new URL(id + suffix, ctx.parentURL);
        if (existsSync(url)) return next(url.href, ctx);
      }
    }
    return next(id, ctx);
  },
});

const { locateWorldCoord, runOverviewBenchmark, WorldTileCoordinator } =
  await import('../../packages/client/src/world-browser/index.ts');

const NBTIFY_ENTRY = new URL(
  '../../packages/client/node_modules/nbtify/dist/index.js',
  import.meta.url,
);

export async function verifyWorldBrowserContract() {
  const nbt = await import(NBTIFY_ENTRY.href);
  const dir = mkdtempSync(join(tmpdir(), 'owf-p1-25-'));
  try {
    const javaDir = join(dir, 'overworld');
    mkdirSync(join(javaDir, 'region'), { recursive: true });
    const lvl = await nbt.write(
      { Data: { LevelName: 'BrowserSample', DataVersion: new nbt.Int32(4189) } },
      { endian: 'big', compression: null, bedrockLevel: false },
    );
    writeFileSync(join(javaDir, 'level.dat'), gzipSync(lvl));
    const chunk = await nbt.write(
      {
        xPos: new nbt.Int32(0),
        zPos: new nbt.Int32(0),
        sections: [
          { Y: new nbt.Int8(0), block_states: { palette: [{ Name: 'minecraft:stone' }] } },
        ],
      },
      { endian: 'big', compression: null, bedrockLevel: false },
    );
    const z = deflateSync(chunk);
    const mca = Buffer.alloc(12288);
    mca.writeUInt32BE((2 << 8) | 1, 0);
    mca.writeUInt32BE(z.byteLength + 1, 8192);
    mca[8196] = 2;
    z.copy(mca, 8197);
    const mcaPath = join(javaDir, 'region', 'r.0.0.mca');
    writeFileSync(mcaPath, mca);
    const shaBefore = createHash('sha256').update(readFileSync(mcaPath)).digest('hex');
    const verified = await verifyJavaWorld(javaDir, { cliStarted: true });
    const shaAfter = createHash('sha256').update(readFileSync(mcaPath)).digest('hex');

    const coord = new WorldTileCoordinator(
      {
        sourceId: 's1',
        displayName: 'sample',
        platform: 'java',
        version: '1.20.1',
        dimension: 'overworld',
        readOnly: true,
      },
      16,
    );
    const gen1 = coord.getGeneration();
    coord.switchSource({
      sourceId: 's2',
      displayName: 'sample2',
      platform: 'mcworld',
      version: '1.20.0',
      dimension: 'overworld',
      readOnly: true,
    });
    const stale = coord.ingestTileResponse(gen1, 0, 0, 'loaded');
    const b1024 = runOverviewBenchmark(1024, 6, 48);
    const b4096 = runOverviewBenchmark(4096, 6, 48);

    const edges = [
      locateWorldCoord(-1, -1),
      locateWorldCoord(0, 0),
      locateWorldCoord(511, 511),
      locateWorldCoord(512, 512),
    ];

    return {
      ok:
        verified.ok &&
        shaBefore === shaAfter &&
        !stale.accepted &&
        edges[0].regionX === -1 &&
        edges[2].regionX === 0 &&
        edges[3].regionX === 1 &&
        b1024.cachePeakTiles <= 48 &&
        b4096.cachePeakTiles <= 48,
      sourceUnchanged: shaBefore === shaAfter,
      edges,
      staleDiscarded: stale.discardedReason,
      benchmark: { b1024, b4096 },
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
