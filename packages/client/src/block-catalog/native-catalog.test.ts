import { readFileSync } from 'node:fs';
import { it, expect, describe } from 'vitest';
import {
  buildCatalogFromBridgeSnapshot,
  searchCatalog,
  changeProperty,
  recordForEntry,
  displayName,
  typedValues,
  validateMaterialSelection,
  type BridgeSnapshotRaw,
} from './index';

const raw = JSON.parse(
  readFileSync('crates/session/src/editing/bridge_data.json', 'utf8'),
) as BridgeSnapshotRaw;
const catalog = buildCatalogFromBridgeSnapshot(raw);

describe.each(['java', 'bedrock'] as const)('%s offline catalog', (platform) => {
  it.each([
    ['云杉木板', 'spruce_planks'],
    ['深板岩砖', 'deepslate_bricks'],
    ['蓝色羊毛', 'blue_wool'],
    ['白桦楼梯', 'birch_stairs'],
    ['樱花木板', 'cherry_planks'],
    ['红色染色玻璃', 'red_stained_glass'],
    ['黑色陶瓦', 'black_terracotta'],
    ['蓝色混凝土', 'blue_concrete'],
    ['橡木台阶', 'oak_slab'],
    ['石砖台阶', 'stone_brick_slab'],
    ['花岗岩', 'granite'],
  ])('prioritizes %s and keeps native identity for %s', (zh, id) => {
    for (const query of [zh, id, 'minecraft:' + id, id.replaceAll('_', ' ').toUpperCase()]) {
      const found = searchCatalog(catalog, platform, query)[0]!;
      expect(found, query).toBeDefined();
      const record = recordForEntry(found, query);
      expect(displayName(found, record.properties), query).toBe(zh);
      if (platform === 'java') expect(record.id).toBe('minecraft:' + id);
      else {
        expect(found.nativeRows).toContainEqual(record.properties);
        if (id === 'spruce_planks') {
          expect(record.id).toBe('minecraft:planks');
          expect(record.properties).toEqual({ wood_type: 'spruce' });
          expect(catalog.byPlatformId.bedrock.has('minecraft:spruce_planks')).toBe(false);
        }
      }
    }
  });
  it('collapses stair states into one card', () => {
    expect(searchCatalog(catalog, platform, 'minecraft:oak_stairs')).toHaveLength(1);
  });
});

it('retains all 8169 typed states and selects a real row for every default and coupled domain', () => {
  let coupled = 0;
  const actual = [];
  for (const e of catalog.bedrock) {
    const base = recordForEntry(e);
    expect(e.nativeRows).toContainEqual(base.properties);
    for (const row of e.nativeRows!) actual.push([e.bareId, row]);
    if (e.properties.reduce((n, p) => n * p.allowedValues.length, 1) === e.stateCount) continue;
    coupled++;
    for (const p of e.properties)
      for (const value of typedValues(e, p.name)) {
        const changed = changeProperty(e, base, p.name, value)!;
        expect(changed.properties[p.name]).toBe(value);
        expect(e.nativeRows).toContainEqual(changed.properties);
      }
  }
  expect(coupled).toBe(17);
  expect(actual).toEqual([...raw.bedrockPalette].sort(([a], [b]) => a.localeCompare(b)));
});

it('rejects a mismatched type or impossible row without repairing the source silently', () => {
  const stairs = catalog.byPlatformId.bedrock.get('minecraft:oak_stairs')!;
  const record = recordForEntry(stairs);
  expect(record.properties.upside_down_bit).toBe(false);
  expect(typeof record.properties.weirdo_direction).toBe('number');
  expect(changeProperty(stairs, record, 'weirdo_direction', '2')).toBeUndefined();
  expect(changeProperty(stairs, record, 'upside_down_bit', 'false')).toBeUndefined();
  const cauldron = catalog.byPlatformId.bedrock.get('minecraft:cauldron')!;
  const bad = {
    ...recordForEntry(cauldron),
    properties: { cauldron_liquid: 'lava', fill_level: 3 },
  };
  expect(validateMaterialSelection(catalog, bad).restrictedReasons).toContain('invalid_property');
  expect(changeProperty(cauldron, bad, 'fill_level', 6)).toBeUndefined();
  expect(validateMaterialSelection(catalog, { ...bad, properties: {} }).ok).toBe(false);
});

it('rejects incomplete Java records instead of assuming a default stair orientation', () => {
  const entry = catalog.byPlatformId.java.get('minecraft:oak_stairs')!;
  const incomplete = { ...recordForEntry(entry), properties: { half: 'top' } };
  expect(validateMaterialSelection(catalog, incomplete).ok).toBe(false);
  expect(changeProperty(entry, incomplete, 'facing', 'north')).toBeUndefined();
});
