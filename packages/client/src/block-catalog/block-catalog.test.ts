import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildCatalogFromBridgeSnapshot,
  canonicalIdentityKey,
  ProjectHotbarStore,
  resolveThumbnail,
  searchCatalog,
  validateMaterialSelection,
  type BridgeSnapshotRaw,
} from './index';

function loadFullSnapshot(): BridgeSnapshotRaw {
  const path = resolve('crates/session/src/editing/bridge_data.json');
  return JSON.parse(readFileSync(path, 'utf8')) as BridgeSnapshotRaw;
}

describe('block-catalog (P1-22)', () => {
  it('loads real bridge_data.json counts: Java 1003 IDs, Bedrock 696 IDs / 8169 states', () => {
    const catalog = buildCatalogFromBridgeSnapshot(loadFullSnapshot());
    expect(catalog.stats.javaUniqueIds).toBe(1003);
    expect(catalog.stats.javaTotalStates).toBe(24135);
    expect(catalog.stats.bedrockUniqueIds).toBe(696);
    expect(catalog.stats.bedrockTotalStates).toBe(8169);
    expect(catalog.stats.javaWritableIds + catalog.stats.javaRestrictedIds).toBe(1003);
    expect(catalog.stats.bedrockWritableIds + catalog.stats.bedrockRestrictedIds).toBe(696);
  });

  it('searches Chinese names, collapses stair orientations into one card, validates properties, and handles missing textures', () => {
    const catalog = buildCatalogFromBridgeSnapshot(loadFullSnapshot());

    expect(searchCatalog(catalog, 'java', '云杉木板').map((e) => e.id)).toContain(
      'minecraft:spruce_planks',
    );
    expect(searchCatalog(catalog, 'java', '深板岩砖').map((e) => e.id)).toContain(
      'minecraft:deepslate_bricks',
    );
    expect(searchCatalog(catalog, 'java', '蓝色羊毛').map((e) => e.id)).toContain(
      'minecraft:blue_wool',
    );

    const stairCards = searchCatalog(catalog, 'java', '橡木楼梯');
    expect(stairCards.filter((e) => e.id === 'minecraft:oak_stairs')).toHaveLength(1);
    const stair = stairCards.find((e) => e.id === 'minecraft:oak_stairs')!;
    expect(stair.stateCount).toBeGreaterThan(1);

    const validStair = {
      platform: 'java' as const,
      version: '1.20.1',
      id: 'minecraft:oak_stairs',
      properties: { facing: 'east', half: 'top', shape: 'straight', waterlogged: 'false' },
      targetFormat: 'schem' as const,
    };
    expect(validateMaterialSelection(catalog, validStair).ok).toBe(true);

    const badStair = {
      ...validStair,
      properties: { facing: 'up' },
    };
    const badRes = validateMaterialSelection(catalog, badStair);
    expect(badRes.ok).toBe(false);
    expect(badRes.restrictedReasons).toContain('invalid_property');

    // Pack switch & missing texture fallback never change canonical identity.
    const packA = resolveThumbnail(stair, 'vanilla', new Set(['minecraft:oak_stairs']));
    const packB = resolveThumbnail(stair, 'minimal', new Set());
    expect(packA.status).toBe('ready');
    expect(packB.status).toBe('missing_fallback');
    expect(canonicalIdentityKey(validStair)).toBe(
      'minecraft:oak_stairs[facing=east,half=top,shape=straight,waterlogged=false]',
    );
  });

  it('persists per-project 9-slot hotbar, favorites, and recent selections across reopen', () => {
    const store = new ProjectHotbarStore();
    const wool = {
      platform: 'java' as const,
      version: '1.20.1',
      id: 'minecraft:blue_wool',
      properties: {},
      targetFormat: 'schem' as const,
    };
    store.setSlot('proj-a', 0, wool);
    store.toggleFavorite('proj-a', 'minecraft:blue_wool');

    const reopened = ProjectHotbarStore.restore(store.serialize());
    expect(reopened.get('proj-a').slots[0]?.id).toBe('minecraft:blue_wool');
    expect(reopened.get('proj-a').favorites).toEqual(['minecraft:blue_wool']);
    expect(reopened.get('proj-b').slots[0]).toBeNull();
  });

  it('enforces version, target format, cross-platform opt-in, same-name differences, and state value types', () => {
    const catalog = buildCatalogFromBridgeSnapshot(loadFullSnapshot());

    // Unknown version + cross-platform mcstructure must NOT be exportable (only sample).
    const unknownVer = validateMaterialSelection(catalog, {
      platform: 'java',
      version: 'unknown',
      id: 'minecraft:stone',
      properties: {},
      targetFormat: 'mcstructure',
    });
    expect(unknownVer.ok).toBe(false);
    expect(unknownVer.allowedOps).toEqual(['sample']);
    expect(unknownVer.restrictedReasons).toContain('unsupported_version');

    // Supported Java 1.20.1 + schem is writable and exportable.
    const samePlatform = validateMaterialSelection(catalog, {
      platform: 'java',
      version: '1.20.1',
      id: 'minecraft:stone',
      properties: {},
      targetFormat: 'schem',
    });
    expect(samePlatform.ok).toBe(true);
    expect(samePlatform.allowedOps).toContain('export');

    // Cross-platform Java -> mcstructure denied by default; allowed only with explicit opt-in & mapping.
    const crossDefault = validateMaterialSelection(catalog, {
      platform: 'java',
      version: '1.20.1',
      id: 'minecraft:stone',
      properties: {},
      targetFormat: 'mcstructure',
    });
    expect(crossDefault.ok).toBe(false);
    expect(crossDefault.allowedOps).not.toContain('export');
    expect(crossDefault.restrictedReasons).toContain('cross_platform_unverified');

    const crossOptIn = validateMaterialSelection(
      catalog,
      {
        platform: 'java',
        version: '1.20.1',
        id: 'minecraft:stone',
        properties: {},
        targetFormat: 'mcstructure',
      },
      { allowCrossPlatformExport: true },
    );
    expect(crossOptIn.ok).toBe(true);
    expect(crossOptIn.allowedOps).toContain('export');
    expect(crossOptIn.message).toContain('Rust');

    // Same block name across platforms differs in property schema & value types.
    const bedrockStone = validateMaterialSelection(catalog, {
      platform: 'bedrock',
      version: '18087969',
      id: 'minecraft:stone',
      properties: { stone_type: 'stone' },
      targetFormat: 'mcstructure',
    });
    expect(bedrockStone.ok).toBe(true);
    expect(bedrockStone.allowedOps).toContain('export');

    // State type mismatch: Java oak_stairs waterlogged expects string 'false', not boolean false.
    const typeMismatch = validateMaterialSelection(catalog, {
      platform: 'java',
      version: '1.20.1',
      id: 'minecraft:oak_stairs',
      properties: { facing: 'north', half: 'bottom', shape: 'straight', waterlogged: false },
      targetFormat: 'schem',
    });
    expect(typeMismatch.ok).toBe(false);
    expect(typeMismatch.restrictedReasons).toContain('state_type_mismatch');
  });
});
