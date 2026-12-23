// Offline verifier for P1-22 using real crates/session/src/editing/bridge_data.json snapshot.
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';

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

const { buildCatalogFromBridgeSnapshot, searchCatalog, validateMaterialSelection } =
  await import('../../packages/client/src/block-catalog/index.ts');

export function verifyBlockCatalogContract() {
  const raw = JSON.parse(
    readFileSync(resolve('crates/session/src/editing/bridge_data.json'), 'utf8'),
  );
  const catalog = buildCatalogFromBridgeSnapshot(raw);
  const spruceHits = searchCatalog(catalog, 'java', '云杉木板').map((e) => e.id);
  const deepslateHits = searchCatalog(catalog, 'java', '深板岩砖').map((e) => e.id);
  const woolHits = searchCatalog(catalog, 'java', '蓝色羊毛').map((e) => e.id);
  const stairCards = searchCatalog(catalog, 'java', '橡木楼梯').filter(
    (e) => e.id === 'minecraft:oak_stairs',
  );
  const badProp = validateMaterialSelection(catalog, {
    platform: 'java',
    version: '1.20.1',
    id: 'minecraft:oak_stairs',
    properties: { facing: 'up' },
    targetFormat: 'schem',
  });

  return {
    ok:
      catalog.stats.javaUniqueIds === 1003 &&
      catalog.stats.javaTotalStates === 24135 &&
      catalog.stats.bedrockUniqueIds === 696 &&
      catalog.stats.bedrockTotalStates === 8169 &&
      spruceHits.includes('minecraft:spruce_planks') &&
      deepslateHits.includes('minecraft:deepslate_bricks') &&
      woolHits.includes('minecraft:blue_wool') &&
      stairCards.length === 1 &&
      !badProp.ok,
    stats: catalog.stats,
    queries: {
      spruceFound: spruceHits.includes('minecraft:spruce_planks'),
      deepslateFound: deepslateHits.includes('minecraft:deepslate_bricks'),
      blueWoolFound: woolHits.includes('minecraft:blue_wool'),
      oakStairsCardCount: stairCards.length,
    },
    invalidStateRejected: !badProp.ok,
  };
}
