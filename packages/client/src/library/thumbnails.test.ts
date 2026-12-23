import { describe, expect, it } from 'vitest';
import { createSchematic, encodeSchematic } from '../archivox';
import { AssetLibraryStore, MemoryLibraryBackend } from './store';
import { ThumbnailQueue } from './thumbnails';

async function sampleSchem(state: string) {
  const doc = createSchematic({ width: 3, height: 2, length: 2 }, 3465);
  return encodeSchematic(doc, [
    { x: 0, y: 0, z: 0, state },
    { x: 1, y: 0, z: 0, state: 'minecraft:oak_planks' },
    { x: 2, y: 1, z: 1, state: 'minecraft:glass' },
  ]);
}

describe('ThumbnailQueue (P1-13 Milestone 5)', () => {
  it('renders isometric SVG for Java blueprints, caches, discards, and rebuilds cleanly', async () => {
    const store = new AssetLibraryStore(new MemoryLibraryBackend(), () => 1735689600000);
    const added = await store.addAsset({
      name: 'cottage.schem',
      bytes: await sampleSchem('minecraft:stone_bricks'),
    });
    const ref = { assetId: added.entry.assetId, version: 1 };
    const queue = new ThumbnailQueue(store, 2, 4);

    const url = await queue.load(ref);
    expect(url.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(decodeURIComponent(url)).toContain('<polygon');
    expect(queue.cachedCount).toBe(1);
    expect(await store.getThumbnail(ref)).toBeDefined();

    // Clearing thumbnails drops cached entries; subsequent load rebuilds transparently.
    await queue.clear();
    expect(queue.cachedCount).toBe(0);
    expect(await store.getThumbnail(ref)).toBeUndefined();

    const rebuilt = await queue.load(ref);
    expect(rebuilt).toBe(url);
    expect(await store.getThumbnail(ref)).toBeDefined();
  });

  it('falls back to a clear format placeholder for mcstructure stubs without blocking placement', async () => {
    const store = new AssetLibraryStore(new MemoryLibraryBackend(), () => 1735689600000);
    const bed = await store.addAsset({
      name: 'hut.mcstructure',
      bytes: new Uint8Array([10, 0, 0, 0]),
    });
    const ref = { assetId: bed.entry.assetId, version: 1 };
    const queue = new ThumbnailQueue(store, 2, 8);
    const url = await queue.load(ref);
    const decoded = decodeURIComponent(url);
    expect(decoded).toContain('MCSTRUCTURE');
    expect(decoded).toContain('BEDROCK');
  });

  it('bounds memory cache entries to maxEntries', async () => {
    const store = new AssetLibraryStore(new MemoryLibraryBackend(), () => 1735689600000);
    const queue = new ThumbnailQueue(store, 2, 2);
    const ids = [];
    for (let i = 0; i < 4; i++) {
      const a = await store.addAsset({
        name: `b-${i}.schem`,
        bytes: await sampleSchem('minecraft:stone'),
      });
      ids.push({ assetId: a.entry.assetId, version: 1 });
    }
    await Promise.all(ids.map((ref) => queue.load(ref)));
    expect(queue.cachedCount).toBeLessThanOrEqual(2);
  });
});
