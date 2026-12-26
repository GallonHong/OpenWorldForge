import { describe, it, expect } from 'vitest';
import Ajv2020 from 'ajv/dist/2020';
import schema from '../../../contracts/world-plan.schema.json';
import sample from '../../../contracts/world-city.example.json';
import {
  cityExample,
  demoShop,
  editableGraph,
  isCityAsset,
  isCityPlan,
  isCityPreview,
  isWorldPlan,
  readCityAsset,
  slopePreset,
} from './world-plan';
import { AssetLibraryStore, MemoryLibraryBackend } from './library';
import { createSchematic, encodeSchematic } from './archivox';
const validate = new Ajv2020().compile(schema);
describe('城市草稿、地形与材质联合契约', () => {
  it('真实商街示例只在明确选择时载入商铺，三个模式都能重放', () => {
    expect(cityExample().city!.assets).toEqual([]);
    const example = cityExample(true);
    expect(example).toEqual(sample);
    for (const mode of ['auto', 'semi', 'manual'] as const) {
      const doc = cityExample(true, mode);
      const region = doc.regions[0]!;
      const graph = editableGraph(slopePreset());
      Object.assign(graph.nodes.at(-1)!, { vegetation: 25, decoration: 10 });
      region.graph = graph;
      doc.nature = {
        locks: [],
        bindings: [],
        keep: [],
        reeds: 20,
        sweep: {
          mode: 'cut',
          curve: 'linear',
          material: 'stone',
          points: [
            [-50, 64, 20],
            [-21, 65, 36],
          ],
          radius: 3,
          clearance: 4,
        },
      };
      expect(validate(doc), JSON.stringify(validate.errors)).toBe(true);
      expect(isWorldPlan(JSON.parse(JSON.stringify(doc)))).toBe(true);
    }
    example.city!.assets[0]!.blocks.pop();
    expect(demoShop().blocks).toHaveLength(80);
  });
  it('校验边界、输入预算、唯一分区和锁定建筑来源', () => {
    const doc = cityExample(true);
    const g = doc.city!;
    const shop = g.assets[0]!;
    const pin = {
      lotId: 'block-1',
      assetId: shop.id,
      version: 1,
      origin: [15, 60, -23],
      rotation: 90,
    };
    const bad = [
      { width: 4 },
      { width: 1 },
      { mode: 'semi', streets: [] },
      { zones: [] },
      { zones: [{ ...g.zones[0], spacing: 11 }] },
      {
        streets: [
          {
            id: 1,
            width: 3,
            points: [
              [1, 1],
              [64, 1],
            ],
          },
        ],
      },
      { assets: [{ ...shop, entrance: { local: [0, 0, 0], face: '+Y' } }] },
      { pins: [{ ...pin, rotation: 11 }] },
      { assets: [{ ...shop, blocks: [[0, 0, 0, -1]] }] },
    ];
    for (const broken of bad) {
      const copy = { ...doc, city: { ...g, ...broken } };
      expect(validate(copy)).toBe(false);
      expect(isWorldPlan(copy)).toBe(false);
    }
    expect(isCityPlan({ ...g, pins: [pin] })).toBe(true);
    expect(isCityPlan({ ...g, pins: [pin, pin] })).toBe(false);
    expect(isCityPlan({ ...g, pins: [pin], omit: [pin.lotId] })).toBe(false);
    expect(isCityPlan({ ...g, pins: [{ ...pin, version: 2 }] })).toBe(false);
    expect(isCityPlan({ ...g, zones: [...g.zones, ...g.zones] })).toBe(false);
    expect(
      isCityPlan({
        ...g,
        streets: [
          {
            id: 1,
            width: 3,
            points: [
              [1, 1],
              [1, 1],
            ],
          },
        ],
      }),
    ).toBe(false);
    expect(isWorldPlan({ ...doc, regions: [] })).toBe(false);
    expect(isWorldPlan({ ...doc, nature: { locks: [], bindings: [], keep: [], reeds: 101 } })).toBe(
      false,
    );
    for (const badAsset of [
      { blocks: [[0, 0, 0, 5]] },
      {
        blocks: [
          [0, 0, 0, 0],
          [0, 0, 0, 1],
        ],
      },
      { size: [128, 128, 128] },
      { palette: ['minecraft:air'] },
      { palette: ['foo:block'] },
      { palette: ['minecraft:stone[not valid]'] },
      { entrance: { local: [5, 0, 4], face: '+Z' } },
      { digest: '/' },
      { privatePath: 'anything' },
    ])
      expect(isCityAsset({ ...shop, ...badAsset })).toBe(false);
  });
  it('兼容带阻断信息的原生预览，拒绝丢失引用或越界列', () => {
    const c = {
      valid: false,
      streets: [],
      junctions: [],
      roadCells: [],
      lots: [],
      buildings: [],
      issues: [{ code: 'blocked', message: '连续道路被阻挡', at: [-63, 60] }],
    };
    expect(isCityPreview(c)).toBe(true);
    expect(isCityPreview({ ...c, roadCells: [[0, 64]] })).toBe(false);
    expect(
      isCityPreview({
        ...c,
        buildings: [
          {
            lotId: 'other',
            assetId: 'shop',
            version: 1,
            origin: [0, 64, 0],
            size: [3, 4, 3],
            rotation: 0,
            entrance: [1, 65, 2],
            path: [],
          },
        ],
      }),
    ).toBe(false);
  });
});
describe('商铺版本绑定', () => {
  it('通过 Archivox 读取所选版本的真实方块，未确认和已移除的版本不回退', async () => {
    const store = new AssetLibraryStore(new MemoryLibraryBackend());
    const src = demoShop();
    const doc = createSchematic({ width: 5, height: 4, length: 5 });
    const blocks = src.blocks.map(([x, y, z, i]) => ({ x, y, z, state: src.palette[i]! }));
    const bytes = await encodeSchematic(doc, blocks);
    const { entry, version: v } = await store.addAsset({ name: 'shop.schem', bytes });
    await expect(readCityAsset(store, v)).rejects.toThrow('入口');
    await store.confirmFacade(v, v.digest, entry.revision ?? 0, '0'.repeat(100), src.entrance);
    const next = await store.createVersion(v.assetId, { name: 'shop-v2.schem', bytes });
    await expect(readCityAsset(store, next.version)).rejects.toThrow('入口');
    const bound = await readCityAsset(store, v);
    expect(bound.version).toBe(1);
    expect(bound.digest).toBe(v.digest);
    expect(bound.entrance).toEqual(src.entrance);
    expect(bound.blocks.map(([x, y, z, i]) => ({ x, y, z, state: bound.palette[i] }))).toEqual(
      blocks,
    );
    await store.removeAsset(v.assetId);
    await expect(readCityAsset(store, v)).rejects.toThrow('不存在');
    expect(bound.blocks).toHaveLength(80);
  });
});

it('桥梁只能显式开启，必须为两点直线以及 13 格引道，旧路线仍有效', () => {
  const doc = cityExample(false, 'semi');
  const street = doc.city!.streets[0]!;
  street.width = 13;
  street.bridge = true;
  expect(validate(doc)).toBe(true);
  expect(isWorldPlan(doc)).toBe(true);
  street.points = [
    [1, 1],
    [5, 9],
  ];
  expect(isWorldPlan(doc)).toBe(false);
  street.bridge = false;
  expect(isWorldPlan(doc)).toBe(true);
  street.bridge = true;
  street.width = 5;
  expect(validate(doc)).toBe(false);
  expect(isWorldPlan(doc)).toBe(false);
  street.width = 13;
  street.points = [
    [1, 1],
    [1, 6],
    [1, 7],
  ];
  expect(validate(doc)).toBe(false);
  expect(isWorldPlan(doc)).toBe(false);
});
