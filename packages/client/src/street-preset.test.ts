import { it, expect, vi } from 'vitest';
import type { EditStatus } from './voxels';
import type { Snapshot } from './extraction';
import { saveStreetPreset, loadStreetPreset, streetPresets } from './street-preset';
import { AssetLibraryStore, MemoryLibraryBackend } from './library';
import { createSchematic, encodeSchematic } from './archivox';
const makeEdit = () =>
  ({
    token: 5,
    revision: 7,
    pending: 0,
    groups: [
      {
        id: 257,
        cells: [
          [17, 60, -13],
          [19, 60, -13],
        ],
      },
      { id: 258, cells: [[30, 60, 11]] },
    ],
    district: {
      preset: 'victorian_harbor',
      street: {
        id: 1,
        width: 3,
        style: 'hillside',
        shops: [
          {
            kind: 'tavern',
            group: 257,
            door: [17, 60, -13],
            toward: [1, 0],
            locked: false,
            edited: true,
          },
          {
            kind: 'fishMarket',
            group: 258,
            door: [30, 60, 11],
            toward: [1, 0],
            locked: true,
            edited: true,
          },
        ],
      },
    },
  }) as unknown as EditStatus;
function storage() {
  let data: string | null = null;
  return {
    getItem: () => data,
    setItem: (_: string, value: string) => {
      data = value;
    },
  };
}
function sample(): Snapshot {
  return {
    source: {
      sourceId: 'mock',
      displayName: '商铺样本',
      platform: 'java',
      dimension: 'overworld',
      version: '3465',
      readOnly: true,
    },
    fingerprint: 'x',
    dataVersion: 3465,
    min: [17, 60, -13],
    size: [3, 1, 1],
    holes: [],
    palette: [
      { id: 'minecraft:air' },
      { id: 'minecraft:gold_block' },
      { id: 'minecraft:stone' },
      { id: 'minecraft:glowstone' },
    ],
    cells: [
      [0, 1],
      [1, 3],
      [2, 2],
    ],
  };
}
it('selectively captures exact members, pins the immutable version across projects, and never falls back to latest', async () => {
  const backend = new MemoryLibraryBackend(),
    lib = new AssetLibraryStore(backend),
    presets = storage();
  const read = vi.fn(async () => sample());
  const saved = await saveStreetPreset(lib, makeEdit(), '西岸街', new Set([257]), presets, read);
  expect(read).toHaveBeenCalledTimes(1);
  const ref = saved.shops[0]!.source!;
  expect(ref.version).toBe(1);
  expect(saved.shops[1]!.source).toBeUndefined();
  expect((await lib.listAssets()).items).toHaveLength(1);
  const other = new AssetLibraryStore(backend);
  const bytes = await encodeSchematic(createSchematic({ width: 1, height: 1, length: 1 }, 3465), [
    { x: 0, y: 0, z: 0, state: 'minecraft:iron_block' },
  ]);
  await other.createVersion(ref.assetId, { name: 'v2.schem', bytes });
  const recipe = streetPresets(presets)[0]!;
  const result = await loadStreetPreset(other, recipe, [
    [20, 0],
    [20, 16],
  ]);
  expect(result.path).toEqual([
    [20, 0],
    [20, 16],
  ]);
  expect(result.templates?.[0]?.palette).toEqual(['minecraft:gold_block', 'minecraft:stone']);
  expect(result.templates?.[0]?.blocks).toEqual([
    [0, 0, 0, 0],
    [2, 0, 0, 1],
  ]);
  expect(result.templates?.[1]).toBeNull();
  expect(result.templates?.[0]?.source.version).toEqual(1);
  await expect(
    loadStreetPreset(
      other,
      { ...recipe, shops: [{ kind: 'tavern', source: { ...ref, version: 3 } }] },
      [],
    ),
  ).rejects.toThrow();
});
it('keeps street layout and tree policy while replacing the source polygon in a new project', async () => {
  const lib = new AssetLibraryStore(new MemoryLibraryBackend()),
    presets = storage(),
    edit = makeEdit();
  const old = edit.district!.street!;
  old.zone = {
    layout: 'market',
    outline: [
      [101, 200],
      [130, 200],
      [130, 230],
      [101, 230],
    ],
  };
  old.preserveTrees = true;
  const saved = await saveStreetPreset(lib, edit, '新河岸', new Set(), presets, async () =>
    sample(),
  );
  expect(saved.layout).toBe('market');
  expect(JSON.stringify(saved)).not.toContain('101');
  const next = await loadStreetPreset(lib, streetPresets(presets)[0]!, [
    [0, 0],
    [15, 0],
    [15, 15],
    [0, 15],
  ]);
  expect(next.zone).toEqual({ layout: 'market', outline: [] });
  expect(next.path).toEqual([
    [0, 0],
    [15, 0],
    [15, 15],
    [0, 15],
  ]);
  expect(next.preserveTrees).toBe(true);
  expect(next.locked).toEqual([]);
  expect(next.id).toBeUndefined();
});
it('never stores stale or partial group data and rolls back independent copies if the preset cannot be written', async () => {
  const lib = new AssetLibraryStore(new MemoryLibraryBackend()),
    edit = makeEdit();
  const broken = {
    getItem: () => null,
    setItem: () => {
      throw Error('已满');
    },
  };
  await expect(
    saveStreetPreset(lib, edit, '旧引用', new Set([999]), storage(), async () => sample()),
  ).rejects.toThrow('变化');
  await expect(
    saveStreetPreset(lib, edit, '未完成', new Set([257]), broken, async () => sample()),
  ).rejects.toThrow('已满');
  expect((await lib.listAssets()).items).toHaveLength(0);
  await expect(
    saveStreetPreset(lib, { ...edit, pending: 1 }, '未确认', new Set([257]), storage(), async () =>
      sample(),
    ),
  ).rejects.toThrow('预览');
});
