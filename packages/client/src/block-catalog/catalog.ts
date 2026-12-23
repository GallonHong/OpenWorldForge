// Builds searchable Java & Bedrock offline catalogs from `crates/session/src/editing/bridge_data.json`
// plus a tiny built-in demo subset for browser UI preview without bundling the full snapshot.
import { BLOCK_ALIASES, humanizeEnName, inferCategory } from './aliases';
import type {
  BlockCatalog,
  BlockPropertyDef,
  BridgeSnapshotRaw,
  CatalogBlockEntry,
  Platform,
  RestrictedReason,
  ThumbnailSlotState,
} from './types';

function isEntityRestricted(bareId: string): boolean {
  return (
    bareId === 'chest' ||
    bareId === 'trapped_chest' ||
    bareId === 'furnace' ||
    bareId === 'barrel' ||
    bareId === 'shulker_box' ||
    bareId.endsWith('_sign') ||
    bareId.endsWith('_banner')
  );
}

function isLossyGroup(bareId: string): boolean {
  return (
    bareId.endsWith('_stairs') ||
    bareId === 'note_block' ||
    (bareId.endsWith('_bed') && bareId !== 'red_bed') ||
    bareId.endsWith('_banner') ||
    bareId.startsWith('potted_')
  );
}

export function buildCatalogFromBridgeSnapshot(raw: BridgeSnapshotRaw): BlockCatalog {
  const reasonCounts: Record<RestrictedReason, number> = {
    lossy_group: 0,
    unmapped_target: 0,
    entity_restricted: 0,
    invalid_property: 0,
    unsupported_version: 0,
    unsupported_target_format: 0,
    cross_platform_unverified: 0,
    state_type_mismatch: 0,
  };

  // Java entries: 1,003 unique IDs, one card per ID (stair orientations collapsed into properties).
  const javaEntries: CatalogBlockEntry[] = [];
  let javaTotalStates = 0;
  let javaWritableIds = 0;
  let javaRestrictedIds = 0;

  for (const [bareId, entry] of Object.entries(raw.java).sort(([a], [b]) => a.localeCompare(b))) {
    const [firstIdx, ...fields] = entry;
    const properties: BlockPropertyDef[] = fields.map(([name, defaultValue, allowedValues]) => ({
      name,
      defaultValue,
      allowedValues: [...allowedValues],
      valueTypes: ['string'],
    }));
    const stateCount = fields.reduce((acc, [, , values]) => acc * values.length, 1);
    javaTotalStates += stateCount;

    const reasons: RestrictedReason[] = [];
    if (isLossyGroup(bareId)) reasons.push('lossy_group');
    if (isEntityRestricted(bareId)) reasons.push('entity_restricted');
    let anyUnmapped = false;
    for (let i = 0; i < stateCount; i++) {
      if (raw.javaToBedrock[firstIdx + i] == null) {
        anyUnmapped = true;
        break;
      }
    }
    if (anyUnmapped) reasons.push('unmapped_target');

    for (const r of reasons) reasonCounts[r] += 1;
    const writable = !reasons.includes('entity_restricted');
    if (writable) javaWritableIds += 1;
    else javaRestrictedIds += 1;

    const alias = BLOCK_ALIASES[bareId];
    javaEntries.push({
      platform: 'java',
      id: `minecraft:${bareId}`,
      bareId,
      zhName: alias?.zh ?? humanizeEnName(bareId),
      enName: alias?.en ?? humanizeEnName(bareId),
      category: alias?.category ?? inferCategory(bareId),
      stateCount,
      properties,
      writable,
      hasCrossPlatformMapping: !anyUnmapped,
      restrictedReasons: reasons,
    });
  }

  // Bedrock entries: 696 distinct identifiers, 8,169 total states.
  const bedrockGroups = new Map<
    string,
    {
      count: number;
      propValues: Map<string, Set<string>>;
      propTypes: Map<string, Set<'string' | 'number' | 'boolean'>>;
    }
  >();
  for (const [name, states] of raw.bedrockPalette) {
    let g = bedrockGroups.get(name);
    if (!g) {
      g = { count: 0, propValues: new Map(), propTypes: new Map() };
      bedrockGroups.set(name, g);
    }
    g.count += 1;
    for (const [k, v] of Object.entries(states)) {
      let set = g.propValues.get(k);
      if (!set) {
        set = new Set();
        g.propValues.set(k, set);
      }
      set.add(String(v));
      let tSet = g.propTypes.get(k);
      if (!tSet) {
        tSet = new Set();
        g.propTypes.set(k, tSet);
      }
      const vt = typeof v === 'boolean' ? 'boolean' : typeof v === 'number' ? 'number' : 'string';
      tSet.add(vt);
    }
  }

  const bedrockEntries: CatalogBlockEntry[] = [];
  let bedrockWritableIds = 0;
  let bedrockRestrictedIds = 0;
  for (const [bareId, g] of [...bedrockGroups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const properties: BlockPropertyDef[] = [...g.propValues.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, vals]) => {
        const sorted = [...vals].sort();
        const types = [...(g.propTypes.get(name) ?? [])].sort();
        return { name, defaultValue: sorted[0] ?? '', allowedValues: sorted, valueTypes: types };
      });
    const reasons: RestrictedReason[] = [];
    if (isEntityRestricted(bareId)) reasons.push('entity_restricted');
    if (isLossyGroup(bareId)) reasons.push('lossy_group');
    const writable = !reasons.includes('entity_restricted');
    if (writable) bedrockWritableIds += 1;
    else bedrockRestrictedIds += 1;

    const alias = BLOCK_ALIASES[bareId];
    bedrockEntries.push({
      platform: 'bedrock',
      id: `minecraft:${bareId}`,
      bareId,
      zhName: alias?.zh ?? humanizeEnName(bareId),
      enName: alias?.en ?? humanizeEnName(bareId),
      category: alias?.category ?? inferCategory(bareId),
      stateCount: g.count,
      properties,
      writable,
      hasCrossPlatformMapping: false,
      restrictedReasons: reasons,
    });
  }

  const javaMap = new Map(javaEntries.map((e) => [e.id, e]));
  const bedrockMap = new Map(bedrockEntries.map((e) => [e.id, e]));

  const bedrockVersionStr = String(raw.bedrockVersion ?? 18087969);
  return {
    stats: {
      javaUniqueIds: javaEntries.length,
      javaTotalStates,
      javaWritableIds,
      javaRestrictedIds,
      bedrockUniqueIds: bedrockEntries.length,
      bedrockTotalStates: raw.bedrockPalette.length,
      bedrockWritableIds,
      bedrockRestrictedIds,
      restrictedReasonCounts: reasonCounts,
    },
    supportedVersions: {
      java: ['1.20', '1.20.1'],
      bedrock: [bedrockVersionStr, '1.20'],
    },
    java: javaEntries,
    bedrock: bedrockEntries,
    byPlatformId: { java: javaMap, bedrock: bedrockMap },
  };
}

export function searchCatalog(
  catalog: BlockCatalog,
  platform: Platform,
  query: string,
  category?: CatalogBlockEntry['category'] | 'all',
): CatalogBlockEntry[] {
  const list = catalog[platform];
  const q = query.trim().toLowerCase();
  return list.filter((entry) => {
    if (category && category !== 'all' && entry.category !== category) return false;
    if (!q) return true;
    const alias = BLOCK_ALIASES[entry.bareId];
    return (
      entry.id.toLowerCase().includes(q) ||
      entry.bareId.toLowerCase().includes(q) ||
      entry.zhName.toLowerCase().includes(q) ||
      entry.enName.toLowerCase().includes(q) ||
      Boolean(alias?.keywords?.some((k) => k.toLowerCase().includes(q)))
    );
  });
}

/** Resolves display label & missing-texture fallback without mutating canonical block identity. */
export function resolveThumbnail(
  entry: CatalogBlockEntry,
  packId: string,
  availableTextureIds: ReadonlySet<string>,
): ThumbnailSlotState {
  const hasTexture = availableTextureIds.has(entry.id) || availableTextureIds.has(entry.bareId);
  return {
    id: entry.id,
    packId,
    status: hasTexture ? 'ready' : 'missing_fallback',
    displayLabel: hasTexture ? entry.zhName : `${entry.zhName}（缺图回退）`,
  };
}

/** Small texture-free demo subset for standalone browser component preview. */
export function createDemoBridgeSnapshot(): BridgeSnapshotRaw {
  return {
    bedrockVersion: 18087969,
    java: {
      spruce_planks: [0],
      deepslate_bricks: [1],
      blue_wool: [2],
      oak_stairs: [
        3,
        ['facing', 'north', ['north', 'south', 'west', 'east']],
        ['half', 'bottom', ['bottom', 'top']],
        [
          'shape',
          'straight',
          ['straight', 'inner_left', 'inner_right', 'outer_left', 'outer_right'],
        ],
        ['waterlogged', 'false', ['false', 'true']],
      ],
      chest: [83, ['facing', 'north', ['north', 'south', 'west', 'east']]],
      stone_bricks: [87],
    },
    bedrockPalette: [
      ['planks', { wood_type: 'spruce' }],
      ['deepslate_bricks', {}],
      ['wool', { color: 'blue' }],
      ['oak_stairs', { weirdo_direction: 0, upside_down_bit: 0 }],
    ],
    javaToBedrock: new Array(90).fill(0),
  };
}
