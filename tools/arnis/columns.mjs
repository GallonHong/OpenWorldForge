// P1-14 terrain column contract v1 validator and conservative voxel->column extractor.
// Separates scalar contract fields from diagnostic metadata.
// Never fabricates ground beneath water or treats roofs/bridge decks as ground.

const I32_MIN = -2147483648;
const I32_MAX = 2147483647;

export const CONTRACT_SAMPLE = Object.freeze({
  schema: 1,
  origin: Object.freeze([-17, -1]),
  size: Object.freeze([3, 2]),
  ground: Object.freeze([3, 2, null, -1, 0, 1]),
  water: Object.freeze([null, null, null, 0, 1, null]),
});

const AIR_IDS = new Set([
  'minecraft:air',
  'minecraft:cave_air',
  'minecraft:void_air',
  'minecraft:structure_void',
]);

const WATER_IDS = new Set([
  'minecraft:water',
  'minecraft:flowing_water',
  'minecraft:bubble_column',
]);

const NATURAL_GROUND_IDS = new Set([
  'minecraft:grass_block',
  'minecraft:dirt',
  'minecraft:coarse_dirt',
  'minecraft:rooted_dirt',
  'minecraft:podzol',
  'minecraft:mycelium',
  'minecraft:mud',
  'minecraft:clay',
  'minecraft:sand',
  'minecraft:red_sand',
  'minecraft:gravel',
  'minecraft:stone',
  'minecraft:deepslate',
  'minecraft:granite',
  'minecraft:diorite',
  'minecraft:andesite',
  'minecraft:tuff',
  'minecraft:calcite',
  'minecraft:bedrock',
  'minecraft:sandstone',
  'minecraft:red_sandstone',
  'minecraft:terracotta',
  'minecraft:snow_block',
  'minecraft:packed_ice',
  'minecraft:ice',
  'minecraft:stone_bricks',
  'minecraft:cobblestone',
]);

const NON_GROUND_STRUCTURAL_RE =
  /(slab|stairs|fence|wall|door|trapdoor|glass|pane|carpet|leaves|log|wood|planks|wool|concrete|banner|sign|lantern|torch|flower|grass$|fern|sapling|rail|chain|iron_bars|bridge|roof)/i;

function isInt32(n) {
  return Number.isInteger(n) && n >= I32_MIN && n <= I32_MAX;
}

/**
 * Validate a P1-14 schema:1 terrain column document.
 */
export function validateTerrainColumns(doc) {
  if (!doc || typeof doc !== 'object') {
    throw new Error('地形列文档必须是对象');
  }
  if (doc.schema !== 1) {
    throw new Error(`不支持的地形列 schema 版本：${doc.schema}（期望 1）`);
  }
  if (!Array.isArray(doc.origin) || doc.origin.length !== 2 || !doc.origin.every(isInt32)) {
    throw new Error('origin 必须是两个 i32 整数 [x, z]');
  }
  if (
    !Array.isArray(doc.size) ||
    doc.size.length !== 2 ||
    !doc.size.every((n) => Number.isInteger(n) && n >= 1 && n <= 512)
  ) {
    throw new Error('size 必须是两个 1..512 的整数 [width, depth]');
  }
  const [ox, oz] = doc.origin;
  const [w, d] = doc.size;
  const lastX = ox + w - 1;
  const lastZ = oz + d - 1;
  if (!isInt32(lastX) || !isInt32(lastZ)) {
    throw new Error(`末列坐标 [${lastX}, ${lastZ}] 溢出 i32`);
  }
  const expected = w * d;
  if (!Array.isArray(doc.ground) || doc.ground.length !== expected) {
    throw new Error(`ground 长度须等于 ${expected}`);
  }
  if (!Array.isArray(doc.water) || doc.water.length !== expected) {
    throw new Error(`water 长度须等于 ${expected}`);
  }
  for (let i = 0; i < expected; i++) {
    const g = doc.ground[i];
    const wt = doc.water[i];
    if (g !== null && !isInt32(g)) {
      throw new Error(`ground[${i}] 须为 i32 整数或 null，收到：${g}`);
    }
    if (wt !== null && !isInt32(wt)) {
      throw new Error(`water[${i}] 须为 i32 整数或 null，收到：${wt}`);
    }
    if (wt !== null && g === null) {
      throw new Error(`索引 ${i}：未知地面列（ground=null）不得出现水面（water=${wt}）`);
    }
    if (wt !== null && g !== null && wt <= g) {
      throw new Error(`索引 ${i}：水面顶格（water=${wt}）必须严格高于固体顶格（ground=${g}）`);
    }
  }
  return {
    ok: true,
    origin: [ox, oz],
    size: [w, d],
    last: [lastX, lastZ],
    count: expected,
    unknownGroundCount: doc.ground.filter((v) => v === null).length,
    waterColumns: doc.water.filter((v) => v !== null).length,
  };
}

export function columnIndex(x, z, origin, size) {
  const lx = x - origin[0];
  const lz = z - origin[1];
  if (lx < 0 || lx >= size[0] || lz < 0 || lz >= size[1]) {
    throw new Error(`坐标 [${x}, ${z}] 超出范围 origin=${origin} size=${size}`);
  }
  return lx + size[0] * lz;
}

export function classifyBlock(blockId) {
  if (!blockId || AIR_IDS.has(blockId)) return 'air';
  if (WATER_IDS.has(blockId)) return 'water';
  if (NON_GROUND_STRUCTURAL_RE.test(blockId)) return 'structure';
  if (NATURAL_GROUND_IDS.has(blockId)) return 'ground';
  return 'solid_other';
}

/**
 * Extract P1-14 scalar columns from a sparse map/iterable of voxel blocks.
 * Each item is { x, y, z, id } or [x, y, z, id].
 *
 * Conservative rules:
 * - Only natural continuous ground solids below air/water qualify as `ground`.
 * - Floating decks/bridges (air gap >= 2 directly underneath) and roof/structure blocks
 *   are ignored as ground and flagged in metadata diagnostics.
 * - Water columns without an observed solid riverbed directly below the water column
 *   report ground=null, water=null and emit a diagnostic.
 */
export function extractTerrainColumnsFromBlocks(blocks, origin, size, opts = {}) {
  const [ox, oz] = origin;
  const [w, d] = size;
  const total = w * d;
  const loadedColumns = opts.loadedColumns ?? null; // Optional Set<"x,z">
  const columns = Array.from({ length: total }, () => []);

  for (const item of blocks) {
    const x = Array.isArray(item) ? item[0] : item.x;
    const y = Array.isArray(item) ? item[1] : item.y;
    const z = Array.isArray(item) ? item[2] : item.z;
    const id = Array.isArray(item) ? item[3] : item.id;
    const lx = x - ox;
    const lz = z - oz;
    if (lx < 0 || lx >= w || lz < 0 || lz >= d) continue;
    const kind = classifyBlock(id);
    if (kind === 'air') continue;
    columns[lx + w * lz].push({ y, id, kind });
  }

  const ground = new Array(total).fill(null);
  const water = new Array(total).fill(null);
  const diagnostics = [];
  let bridgeDeckIgnored = 0;
  let missingRiverbedCount = 0;
  let structureOnlyCount = 0;
  let unloadedCount = 0;

  for (let lz = 0; lz < d; lz++) {
    for (let lx = 0; lx < w; lx++) {
      const idx = lx + w * lz;
      const wx = ox + lx;
      const wz = oz + lz;
      if (loadedColumns && !loadedColumns.has(`${wx},${wz}`)) {
        unloadedCount += 1;
        continue;
      }
      const col = columns[idx];
      if (col.length === 0) continue;
      col.sort((a, b) => a.y - b.y);

      // Identify water span and solids below it.
      const waterCells = col.filter((c) => c.kind === 'water');
      const groundCandidates = col.filter((c) => c.kind === 'ground' || c.kind === 'solid_other');

      if (waterCells.length > 0) {
        const minWaterY = waterCells[0].y;
        const maxWaterY = waterCells[waterCells.length - 1].y;
        // Riverbed must be directly beneath the water column (no air gap) or inside water bottom.
        const bedSolid = [...groundCandidates]
          .filter((c) => c.y < minWaterY)
          .sort((a, b) => b.y - a.y)[0];
        if (!bedSolid || minWaterY - bedSolid.y > 1) {
          missingRiverbedCount += 1;
          diagnostics.push({
            at: [wx, wz],
            code: 'missing_riverbed',
            message: `列 [${wx}, ${wz}] 仅观测到水面（y=${minWaterY}..${maxWaterY}），缺少水下固体床底证据，保留 ground=null`,
          });
          continue;
        }
        ground[idx] = bedSolid.y;
        water[idx] = maxWaterY;
        if (col.some((c) => c.y > maxWaterY && c.kind !== 'water')) {
          bridgeDeckIgnored += 1;
          diagnostics.push({
            at: [wx, wz],
            code: 'bridge_over_water_ignored',
            message: `列 [${wx}, ${wz}] 水面上方存在桥面/构筑物，未将其作为地面`,
          });
        }
        continue;
      }

      if (groundCandidates.length === 0) {
        structureOnlyCount += 1;
        diagnostics.push({
          at: [wx, wz],
          code: 'structure_only',
          message: `列 [${wx}, ${wz}] 仅存在屋顶/构筑物方块，无自然地面证据，保留 ground=null`,
        });
        continue;
      }

      // Walk from bottom up to find the contiguous natural ground surface, ignoring floating decks.
      const natural = groundCandidates.filter((c) => c.kind === 'ground');
      const list = natural.length > 0 ? natural : groundCandidates;
      let surfaceY = list[0].y;
      let sawBridgeGap = false;
      for (let k = 1; k < list.length; k++) {
        const prev = list[k - 1].y;
        const curr = list[k].y;
        if (curr - prev <= 1) {
          surfaceY = curr;
        } else {
          sawBridgeGap = true;
          break;
        }
      }
      if (sawBridgeGap) {
        bridgeDeckIgnored += 1;
        diagnostics.push({
          at: [wx, wz],
          code: 'elevated_deck_ignored',
          message: `列 [${wx}, ${wz}] 忽略悬空层（y>${surfaceY}），保留下层连续地面 y=${surfaceY}`,
        });
      }
      ground[idx] = surfaceY;
    }
  }

  const columnsDoc = {
    schema: 1,
    origin: [ox, oz],
    size: [w, d],
    ground,
    water,
  };
  validateTerrainColumns(columnsDoc);

  return {
    columns: columnsDoc,
    meta: {
      unloadedCount,
      missingRiverbedCount,
      structureOnlyCount,
      bridgeDeckIgnored,
      diagnosticsCount: diagnostics.length,
      diagnostics: diagnostics.slice(0, 64),
    },
  };
}
