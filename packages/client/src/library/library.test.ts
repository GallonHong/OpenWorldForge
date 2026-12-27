import { describe, expect, it } from 'vitest';
import { createSchematic, encodeSchematic } from '../archivox';
import { encodeExtra } from '../archivox/extra';
import { buildCabinSample, CABIN_SIZE, encodeCabinMcstructure } from '../free-build/cabin-export';
import {
  AssetLibraryStore,
  MemoryLibraryBackend,
  validateContractRecord,
  type LibraryAssetEntry,
  type LibraryBackend,
  type LibraryVersionInfo,
} from './index';

async function makeSchem(block: string) {
  const doc = createSchematic({ width: 2, height: 1, length: 1 }, 3465);
  return encodeSchematic(doc, [{ x: 0, y: 0, z: 0, state: block }]);
}

describe('local extraction batches', () => {
  it('reads the generated Bedrock dimensions from its two real layers before recording a receipt', async () => {
    const store = new AssetLibraryStore(new MemoryLibraryBackend());
    const bytes = await encodeCabinMcstructure(CABIN_SIZE, buildCabinSample());
    const name = 'cabin.mcstructure';
    const ref = await store.storeExtracted('bedrock', 'cabin', { bytes, name });
    const detail = await store.getVersion(ref);
    expect(detail.entry.size).toEqual(CABIN_SIZE);
    expect(detail.version.size).toEqual(CABIN_SIZE);
    expect((await store.toAssetPayload(ref)).bytes).toEqual(bytes);
    // A syntactically valid root with a false size must not receive a receipt.
    const invalid = Buffer.from(bytes);
    const dimensions = invalid.indexOf(Buffer.from('size'));
    expect(dimensions).toBeGreaterThan(0);
    invalid.writeInt32LE(2, dimensions + 4 + 1 + 4);
    await expect(
      store.storeExtracted('bedrock', 'wrong', { bytes: invalid, name }),
    ).rejects.toThrow('存储层');
    expect(await store.extractionReceipts('bedrock')).toHaveLength(1);
  });
  it('records concurrent attempts once, shares across batches and restores without reviving requests', async () => {
    const backend = new MemoryLibraryBackend();
    const store = new AssetLibraryStore(backend);
    const reopened = new AssetLibraryStore(backend);
    const input = { name: 'shop.schem', bytes: await makeSchem('minecraft:stone') };
    const [ref, retry] = await Promise.all([
      store.storeExtracted('a', 'op', input),
      reopened.storeExtracted('a', 'op', input),
    ]);
    expect(retry).toEqual(ref);
    expect(await reopened.extractionReceipts('a')).toEqual([{ opId: 'op', ...ref }]);
    expect(await reopened.storeExtracted('b', 'op', input)).toEqual(ref);
    expect((await store.listAssets()).total).toBe(1);
    await expect(
      store.storeExtracted('a', 'op', { ...input, bytes: await makeSchem('minecraft:glass') }),
    ).rejects.toThrow('内容');
    expect(await reopened.undoExtraction('a')).toEqual({ removed: 0, preserved: 1 });
    expect(await store.extractionUndone('a')).toBe(true);
    expect(await store.extractionReceipts('a')).toEqual([]);
    expect(await store.getOriginalBytes(ref)).toEqual(input.bytes);
    expect(await store.undoExtraction('b')).toEqual({ removed: 1, preserved: 0 });
    expect((await reopened.listAssets()).total).toBe(0);
    await expect(store.getVersion(ref)).rejects.toThrow('不存在');
    expect(await store.undoExtraction('b')).toEqual({ removed: 0, preserved: 0 });
    expect(await reopened.restoreExtracted('op')).toEqual(ref);
    expect(await store.getOriginalBytes(ref)).toEqual(input.bytes);
    await expect(store.storeExtracted('b', 'other', input)).rejects.toThrow('撤回');
    await expect(store.storeExtracted('c', 'op', input)).rejects.toThrow('撤回');
  });

  it('preserves subsequent metadata edits, placement, version upgrades and manual removal', async () => {
    const store = new AssetLibraryStore(new MemoryLibraryBackend(), () => 1735689600000);
    const input = { name: 'room.schem', bytes: await makeSchem('minecraft:stone') };
    const create = (id: string) => store.storeExtracted('batch', id, input);
    const renamed = await create('rename');
    await store.renameAsset(renamed.assetId, '新名字');
    const tagged = await create('tag');
    await store.setTags(tagged.assetId, ['建筑', '室内']);
    const starred = await create('star');
    await store.setFavorite(starred.assetId, true);
    await store.setFavorite(starred.assetId, false);
    const used = await create('used');
    await store.toAssetPayload(used);
    const upgraded = await create('upgrade');
    await store.createVersion(upgraded.assetId, {
      ...input,
      bytes: await makeSchem('minecraft:dirt'),
    });
    const deleted = await create('deleted');
    await store.removeAsset(deleted.assetId);
    await expect(create('deleted')).rejects.toThrow('移除');
    await create('untouched');
    expect((await store.undoExtraction('batch')).removed).toBe(1);
    expect((await store.listAssets()).total).toBe(5);
    expect((await store.getVersion(renamed)).entry.name).toBe('新名字');
    expect((await store.getVersion(upgraded)).entry.versions).toEqual([1, 2]);
    await expect(store.restoreExtracted('deleted')).rejects.toThrow();
  });

  it('honors cancellation before and during preparation without publishing a receipt or withdrawal', async () => {
    const store = new AssetLibraryStore(new MemoryLibraryBackend());
    const input = { name: 'shop.schem', bytes: await makeSchem('minecraft:stone') };
    const controller = new AbortController();
    const pending = store.storeExtracted('a', 'op', input, controller.signal);
    controller.abort();
    const aborted = { name: 'AbortError' };
    await expect(pending).rejects.toMatchObject(aborted);
    await expect(
      store.storeExtracted('a', 'op', { ...input, bytes: new Uint8Array() }, controller.signal),
    ).rejects.toMatchObject(aborted);
    expect(await store.extractionReceipts('a')).toEqual([]);
    expect((await store.listAssets()).total).toBe(0);
    const ref = await store.storeExtracted('a', 'op', input);
    await expect(store.undoExtraction('a', controller.signal)).rejects.toMatchObject(aborted);
    expect(await store.extractionUndone('a')).toBe(false);
    expect(await store.extractionReceipts('a')).toEqual([{ opId: 'op', ...ref }]);
  });

  it('cancels a not-yet-parsed item and isolates invalid input', async () => {
    const store = new AssetLibraryStore(new MemoryLibraryBackend());
    const input = { name: 'shop.schem', bytes: await makeSchem('minecraft:stone') };
    const pending = store.storeExtracted('a', 'op', input);
    await store.undoExtraction('a');
    await expect(pending).rejects.toThrow('撤回');
    await expect(
      store.storeExtracted('b', 'op', { ...input, bytes: new Uint8Array() }),
    ).rejects.toThrow();
    expect(await store.extractionReceipts('b')).toEqual([]);
    expect((await store.listAssets()).total).toBe(0);
  });
});

async function makeNbt(block: string) {
  const doc = createSchematic({ width: 2, height: 1, length: 1 }, 3465);
  return (await encodeExtra('nbt', doc, [{ x: 0, y: 0, z: 0, state: block }])).bytes;
}

async function makeLitematic(block: string) {
  const doc = createSchematic({ width: 2, height: 1, length: 1 }, 3465);
  return (await encodeExtra('litematic', doc, [{ x: 0, y: 0, z: 0, state: block }])).bytes;
}

function makeMcstructureStub() {
  return new Uint8Array([10, 0, 0, 0]);
}

describe('AssetLibraryStore (P1-13 Stage 1)', () => {
  it('supports all four formats, Chinese names, tags, favorites, and recent sorting', async () => {
    let clock = 1000;
    const store = new AssetLibraryStore(new MemoryLibraryBackend(), () => (clock += 100));

    const batch = await store.addBatch([
      {
        name: '河岸仓库.schem',
        bytes: await makeSchem('minecraft:stone'),
        tags: ['建筑', '仓库'],
        favorite: true,
      },
      {
        name: '塔楼.nbt',
        bytes: await makeNbt('minecraft:glass'),
        tags: ['建筑'],
      },
      {
        name: '大厅.litematic',
        bytes: await makeLitematic('minecraft:oak_planks'),
        tags: ['室内'],
      },
      {
        name: '小屋.mcstructure',
        bytes: makeMcstructureStub(),
        tags: ['基岩'],
      },
    ]);
    expect(batch.failed).toEqual([]);
    expect(batch.added).toHaveLength(4);

    // Contract v1 strict validation on every emitted record.
    for (const item of batch.added) {
      expect(validateContractRecord(item.record)).toEqual(item.record);
    }

    const favs = await store.listAssets({ view: 'favorites' });
    expect(favs.total).toBe(1);
    expect(favs.items[0]!.name).toBe('河岸仓库');

    const byTag = await store.listAssets({ tag: '建筑' });
    expect(byTag.total).toBe(2);

    const bySearch = await store.listAssets({ search: '仓库' });
    expect(bySearch.total).toBe(1);

    const byFormat = await store.listAssets({ format: 'mcstructure' });
    expect(byFormat.total).toBe(1);
    expect(byFormat.items[0]!.platform).toBe('bedrock');

    await store.markUsed(batch.added[2]!.entry.assetId);
    await store.markUsed(batch.added[0]!.entry.assetId);
    const recent = await store.listAssets({ view: 'recent' });
    expect(recent.items.map((e) => e.name)).toEqual(['河岸仓库', '大厅']);
  });

  it('keeps same-name different-content assets distinct and enforces exact version lookup', async () => {
    const store = new AssetLibraryStore(new MemoryLibraryBackend(), () => 1735689600000);
    const a1 = await store.addAsset({
      name: 'house.schem',
      bytes: await makeSchem('minecraft:stone'),
    });
    const a2 = await store.addAsset({
      name: 'house.schem',
      bytes: await makeSchem('minecraft:glass'),
    });
    expect(a1.entry.assetId).not.toBe(a2.entry.assetId);

    // Create explicit version 2 on a1; version 1 remains immutable.
    const v2 = await store.createVersion(a1.entry.assetId, {
      name: 'house-v2.schem',
      bytes: await makeSchem('minecraft:cobblestone'),
    });
    expect(v2.version.version).toBe(2);
    expect(v2.entry.versions).toEqual([1, 2]);

    // Metadata updates do not bump version.
    await store.renameAsset(a1.entry.assetId, '钟表店');
    await store.setTags(a1.entry.assetId, ['商业', '街角']);
    await store.setFavorite(a1.entry.assetId, true);
    const exactV1 = await store.getVersion({ assetId: a1.entry.assetId, version: 1 });
    expect(exactV1.version.version).toBe(1);
    expect(exactV1.entry.name).toBe('钟表店');
    expect(exactV1.version.digest).not.toBe(v2.version.digest);

    // Missing version never silently falls back to latest.
    await expect(store.getVersion({ assetId: a1.entry.assetId, version: 99 })).rejects.toThrow(
      /不存在/,
    );
  });

  it('isolates corrupt/invalid inputs in batch and preserves old data on storage quota failure', async () => {
    const inner = new MemoryLibraryBackend();
    let failWrites = false;
    const flaky: LibraryBackend = {
      storeExtracted: inner.storeExtracted.bind(inner),
      undoExtraction: inner.undoExtraction.bind(inner),
      extractionUndone: inner.extractionUndone.bind(inner),
      extractionReceipts: inner.extractionReceipts.bind(inner),
      restoreExtracted: inner.restoreExtracted.bind(inner),
      listEntries: () => inner.listEntries(),
      getEntry: (id) => inner.getEntry(id),
      getVersion: (ref) => inner.getVersion(ref),
      getBlob: (ref) => inner.getBlob(ref),
      getThumbnail: (ref) => inner.getThumbnail(ref),
      putEntry: (e) => (failWrites ? Promise.reject(new Error('存储空间不足')) : inner.putEntry(e)),
      putThumbnail: (t) => inner.putThumbnail(t),
      deleteAsset: (id, vs) => inner.deleteAsset(id, vs),
      clearThumbnails: () => inner.clearThumbnails(),
      putAssetAndVersion: (e: LibraryAssetEntry, v: LibraryVersionInfo, b: Uint8Array) =>
        failWrites
          ? Promise.reject(new Error('本地素材库存储空间不足，已保留原有记录'))
          : inner.putAssetAndVersion(e, v, b),
    };
    const store = new AssetLibraryStore(flaky, () => 1735689600000);
    const batch = await store.addBatch([
      { name: 'ok.schem', bytes: await makeSchem('minecraft:stone') },
      { name: 'bad.txt', bytes: new Uint8Array([1, 2, 3]) },
      { name: 'bad.mcstructure', bytes: new Uint8Array([1, 2, 3, 4]) },
      { name: 'empty.schem', bytes: new Uint8Array([]) },
    ]);
    expect(batch.added).toHaveLength(1);
    expect(batch.failed).toHaveLength(3);

    const savedId = batch.added[0]!.entry.assetId;
    failWrites = true;
    await expect(
      store.createVersion(savedId, { name: 'v2.schem', bytes: await makeSchem('minecraft:glass') }),
    ).rejects.toThrow(/空间不足/);
    failWrites = false;

    const intact = await store.getVersion({ assetId: savedId, version: 1 });
    expect(intact.entry.latestVersion).toBe(1);
  });

  it('rebuilds AssetPayload after discarding thumbnails and deletes cleanly', async () => {
    const store = new AssetLibraryStore(new MemoryLibraryBackend(), () => 1735689600000);
    const added = await store.addAsset({
      name: 'bridge.schem',
      bytes: await makeSchem('minecraft:stone_bricks'),
    });
    const ref = { assetId: added.entry.assetId, version: 1 };
    await store.setThumbnail(ref, 'image/png', new Uint8Array([137, 80, 78, 71]));
    expect((await store.getThumbnail(ref))?.mimeType).toBe('image/png');

    await store.clearThumbnails();
    expect(await store.getThumbnail(ref)).toBeUndefined();

    const payload = await store.toAssetPayload(ref);
    expect(payload.format).toBe('schem');
    expect(payload.platform).toBe('java');

    await store.removeAsset(added.entry.assetId);
    await expect(store.getVersion(ref)).rejects.toThrow(/不存在/);
  });

  it('rejects malformed contract records', () => {
    expect(() =>
      validateContractRecord({
        schema: 1,
        assetId: '/abs/path',
        version: 1,
        name: 'bad',
        format: 'schem',
        platform: 'java',
        bytes: 10,
        favorite: false,
        tags: [],
        updatedAt: 0,
      }),
    ).toThrow(/素材标识/);
    expect(() =>
      validateContractRecord({
        schema: 1,
        assetId: 'ok-1',
        version: 1,
        name: 'mismatch',
        format: 'mcstructure',
        platform: 'java',
        bytes: 10,
        favorite: false,
        tags: [],
        updatedAt: 0,
      }),
    ).toThrow(/不匹配/);
    expect(() =>
      validateContractRecord({
        schema: 1,
        assetId: 'ok-2',
        version: 1,
        name: 'dup-tags',
        format: 'schem',
        platform: 'java',
        bytes: 10,
        favorite: false,
        tags: ['a', 'a'],
        updatedAt: 0,
      }),
    ).toThrow(/重复/);
  });
});
