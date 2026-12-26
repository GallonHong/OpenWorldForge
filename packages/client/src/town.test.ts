import { it, expect } from 'vitest';
import Ajv2020 from 'ajv/dist/2020';
import schema from '../../../contracts/world-plan.schema.json';
import {
  townExample,
  isTownHouse,
  bridgeExample,
  defaultCityZone,
  cityExample,
  isCityPreview,
  isCityPlan,
  isWorldPlan,
} from './world-plan';

it('旧方格不加入设施，新建分区优先滨水，推荐示例使用相同种子和不同边界', () => {
  const validate = new Ajv2020().compile(schema);
  const old = cityExample(true);
  expect(old.city!.zones[0]).toMatchObject({ style: 'grid' });
  expect(old.city!.zones[0]?.landmarks).toBeUndefined();
  for (const doc of [old, bridgeExample(), cityExample(true, 'manual')]) {
    expect(doc.city!.zones[0]?.paving).toBe('stone');
    expect(doc.city!.assets.map((a) => a.id)).toEqual(['owf-demo-shop']);
    expect(doc.city!.assets.some(isTownHouse)).toBe(false);
  }
  expect(defaultCityZone(9).paving).toBe('stone');
  expect(defaultCityZone(9)).toMatchObject({ regionId: 9, style: 'waterfront', landmarks: true });
  for (const style of ['waterfront', 'hillside'] as const) {
    const doc = townExample(style);
    expect(doc.seed).toBe(1898);
    expect(doc.regions[0]!.outer).toEqual(
      style === 'waterfront'
        ? [
            [-16, -56],
            [59, -56],
            [59, 56],
            [-16, 56],
          ]
        : [
            [12, -56],
            [61, -56],
            [61, 56],
            [12, 56],
          ],
    );
    expect(doc.city).toMatchObject({
      mode: 'auto',
      width: 5,
      streets: [],
      zones: [{ style, spacing: 28, lotWidth: 8, depth: 9, landmarks: true, paving: 'town' }],
    });
    expect(doc.city!.assets.map((a) => a.name)).toEqual(['青瓦茶铺', '赤陶染坊', '石垣山居']);
    expect(doc.city!.assets.every(isTownHouse)).toBe(true);
    expect(isTownHouse({ ...doc.city!.assets[0]!, digest: 'custom' })).toBe(false);
    expect(new Set(doc.city!.assets.map((a) => JSON.stringify(a.blocks))).size).toBe(3);
    expect(validate(doc)).toBe(true);
    expect(isWorldPlan(doc)).toBe(true);
    doc.city!.zones[0]!.landmarks = false;
    expect(isWorldPlan(doc)).toBe(true);
    const invalid = {
      ...doc,
      city: { ...doc.city, zones: [{ ...doc.city!.zones[0], landmarks: 1 }] },
    };
    expect(isWorldPlan(invalid)).toBe(false);
    expect(validate(invalid)).toBe(false);
  }
});
it('仅允许已核对的三种内置建筑版本作为保留来源，关闭开关不移除原锁', () => {
  const city = townExample('waterfront').city!;
  for (const assetId of ['owf-fish-market', 'owf-tavern', 'owf-lookout']) {
    const pin = { lotId: 'r1-3', assetId, version: 1, origin: [12, 65, 1], rotation: 90 };
    expect(isCityPlan({ ...city, assets: [], pins: [pin] })).toBe(true);
    expect(isCityPlan({ ...city, assets: [], pins: [{ ...pin, version: 2 }] })).toBe(false);
    expect(
      isCityPlan({ ...city, assets: [], pins: [{ ...pin, assetId: 'owf-not-approved' }] }),
    ).toBe(false);
  }
});
it('道路等级与场所可以省略，编号、坐标和地块引用严格检查', () => {
  const street = {
    id: 'road-1',
    manual: false,
    width: 5,
    points: [
      [12, 64, 1],
      [13, 65, 1],
    ],
  };
  const town = {
    valid: true,
    streets: [street],
    roadCells: [],
    junctions: [],
    lots: [{ id: 'r-1', regionId: 1, frontage: [[12, 2]], cells: [[12, 2]], reason: '' }],
    buildings: [],
    issues: [],
  };
  expect(isCityPreview(town)).toBe(true);
  for (const tier of ['main', 'lane', 'path', 'pier'])
    expect(isCityPreview({ ...town, streets: [{ ...street, tier }] })).toBe(true);
  expect(isCityPreview({ ...town, streets: [{ ...street, tier: 'side' }] })).toBe(false);
  const grade = {
    relief: 1,
    ascent: 1,
    descent: 0,
    maxStep: 1,
    maxCut: 2,
    maxFill: 3,
    switchbacks: 0,
  };
  const graded = (value: unknown) =>
    isCityPreview({ ...town, streets: [{ ...street, tier: 'main', grade: value }] });
  expect(graded(grade)).toBe(true);
  expect(graded({ ...grade, maxRunRise: 1 })).toBe(true);
  for (const invalid of [
    null,
    {},
    { ...grade, maxRunRise: null },
    { ...grade, maxStep: -1 },
    { ...grade, relief: 1.5 },
    { ...grade, maxCut: '2' },
    { ...grade, maxFill: undefined },
    { ...grade, maxRunRise: Infinity },
  ])
    expect(graded(invalid)).toBe(false);
  const place = { kind: 'tavern', regionId: 1, lotId: 'r-1', at: [12, 65, 2] };
  expect(
    isCityPreview({ ...town, places: [place, { kind: 'pier', regionId: 1, at: [13, 65, 1] }] }),
  ).toBe(true);
  for (const invalid of [
    { kind: 'club' },
    { regionId: -1 },
    { lotId: 'missing' },
    { at: [64, 68, 12] },
  ])
    expect(isCityPreview({ ...town, places: [{ ...place, ...invalid }] })).toBe(false);
});
