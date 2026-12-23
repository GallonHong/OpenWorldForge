// Tower Bridge axial/transverse profile auditor and cancellable under-bridge water patch planner.
// Never mutates worlds, piers, roads, or protected regions.
import { TOWER_BRIDGE_SPEC } from './upstream.mjs';

const WATER_RE = /water/i;
const AIR_RE = /^(minecraft:)?(air|cave_air|void_air|structure_void)$/i;
const GRAY_PAVING_RE =
  /(light_gray_concrete|gray_concrete|polished_andesite|smooth_stone|stone_bricks|cobblestone|andesite|gravel|gray_concrete_powder)/i;
const ROAD_MARKER_RE = /(black_concrete|gray_concrete|asphalt|white_concrete)/i;

function buildBlockLookup(blocks) {
  const map = new Map();
  for (const b of blocks) {
    const x = Array.isArray(b) ? b[0] : b.x;
    const y = Array.isArray(b) ? b[1] : b.y;
    const z = Array.isArray(b) ? b[2] : b.z;
    const id = Array.isArray(b) ? b[3] : b.id;
    const layer = Array.isArray(b) ? 0 : (b.layer ?? 0);
    if (layer !== 0) continue;
    map.set(`${x},${y},${z}`, String(id));
  }
  return map;
}

function isAir(id) {
  return !id || AIR_RE.test(id);
}

function isWater(id) {
  return Boolean(id && WATER_RE.test(id));
}

function isInBox(x, y, z, box) {
  return (
    x >= box.min[0] &&
    x <= box.max[0] &&
    y >= box.min[1] &&
    y <= box.max[1] &&
    z >= box.min[2] &&
    z <= box.max[2]
  );
}

function projectCoord(centerX, centerZ, axialM, lateralM, angleDeg) {
  const rad = (angleDeg * Math.PI) / 180;
  const sin = Math.sin(rad);
  const cos = Math.cos(rad);
  // Southward bridge axis: (-sin theta, cos theta); rightward lateral: (cos theta, sin theta).
  return [
    Math.round(centerX - axialM * sin + lateralM * cos),
    Math.round(centerZ + axialM * cos + lateralM * sin),
  ];
}

function measureAirClearanceAbove(lookup, x, waterY, z, maxHeight = 64) {
  let clearance = 0;
  for (let dy = 1; dy <= maxHeight; dy++) {
    const id = lookup.get(`${x},${waterY + dy},${z}`);
    if (isAir(id)) clearance += 1;
    else break;
  }
  return clearance;
}

/**
 * Audit Tower Bridge deck, walkways, piers, water continuity, and under-bridge clearance.
 * Generates cancellable correction candidates ONLY for gray paving intruding on water
 * where neighboring water evidence exists and no pier/road/protected box overlaps.
 */
export function auditTowerBridgeProfiles(blocks, options = {}) {
  const centerX = options.centerX ?? 222;
  const centerZ = options.centerZ ?? 224;
  const angleDeg = options.angleDeg ?? TOWER_BRIDGE_SPEC.referenceGeometry.axisDegrees;
  const waterY = options.waterY ?? -62;
  const deckY = options.deckY ?? -52;
  const walkwayY = options.walkwayY ?? -22;
  const axialHalf = options.axialHalf ?? 22;
  const transverseAxial = options.transverseAxial ?? 6;
  const transverseHalf = options.transverseHalf ?? 18;
  const protectedBoxes = options.protectedBoxes ?? [];
  const pierCenters = options.pierCenters ?? [
    [236, 190],
    [204, 266],
  ];
  const pierRadius = options.pierRadius ?? 6;
  const minNeighborWater = options.minNeighborWater ?? 2;

  const lookup = buildBlockLookup(blocks);
  const axialProfile = {
    deck: { solid: 0, total: 0, gaps: [] },
    westWalkway: { solid: 0, total: 0, gaps: [] },
    eastWalkway: { solid: 0, total: 0, gaps: [] },
  };

  for (let s = -axialHalf; s <= axialHalf; s++) {
    const checks = [
      ['deck', 0, deckY],
      ['westWalkway', -8, walkwayY],
      ['eastWalkway', 4, walkwayY],
    ];
    for (const [key, lat, y] of checks) {
      const [x, z] = projectCoord(centerX, centerZ, s, lat, angleDeg);
      const id = lookup.get(`${x},${y},${z}`);
      axialProfile[key].total += 1;
      if (!isAir(id) && !isWater(id)) {
        axialProfile[key].solid += 1;
      } else {
        axialProfile[key].gaps.push([x, y, z]);
      }
    }
  }

  const transverse = [];
  let minClearance = Infinity;
  let waterCount = 0;
  const pavingIntrusions = [];
  const repairCandidates = [];
  const skippedProtected = [];

  for (let lat = -transverseHalf; lat <= transverseHalf; lat++) {
    const [x, z] = projectCoord(centerX, centerZ, transverseAxial, lat, angleDeg);
    const id = lookup.get(`${x},${waterY},${z}`);
    const clearance = measureAirClearanceAbove(lookup, x, waterY, z);
    if (isWater(id)) {
      waterCount += 1;
      minClearance = Math.min(minClearance, clearance);
      transverse.push({ at: [x, waterY, z], id, kind: 'water', clearance });
      continue;
    }

    const nearPier = pierCenters.some(([px, pz]) => Math.hypot(x - px, z - pz) <= pierRadius);
    const inProtected = protectedBoxes.some((box) => isInBox(x, waterY, z, box));
    const grayPaving = Boolean(id && GRAY_PAVING_RE.test(id));
    const neighbors = [
      lookup.get(`${x + 1},${waterY},${z}`),
      lookup.get(`${x - 1},${waterY},${z}`),
      lookup.get(`${x},${waterY},${z + 1}`),
      lookup.get(`${x},${waterY},${z - 1}`),
    ].filter(isWater).length;

    const kind = nearPier
      ? 'pier'
      : grayPaving && neighbors >= minNeighborWater
        ? 'gray_paving_intrusion'
        : 'solid_other';
    transverse.push({ at: [x, waterY, z], id: id ?? 'minecraft:air', kind, clearance, neighbors });

    if (kind === 'gray_paving_intrusion') {
      const reason =
        '河道水位层出现局部灰色铺面，且邻接水体证据充足，疑似道路/广场覆盖层优先于河道';
      pavingIntrusions.push({ at: [x, waterY, z], id, neighborWater: neighbors, reason });
      if (inProtected) {
        skippedProtected.push({ at: [x, waterY, z], reason: '位于保护区内，跳过修正候选' });
      } else if (ROAD_MARKER_RE.test(id) && neighbors < 3) {
        skippedProtected.push({ at: [x, waterY, z], reason: '可能为有效路面且水体证据不足，保留' });
      } else {
        repairCandidates.push({
          min: [x, waterY, z],
          max: [x, waterY, z],
          previous: id,
          block: { id: 'minecraft:water', properties: { level: '0' } },
          cancellable: true,
          reason,
        });
      }
    }
  }

  return {
    frame: { centerX, centerZ, angleDeg, waterY, deckY, walkwayY, transverseAxial },
    axialProfile,
    transverseSummary: {
      samples: transverse.length,
      waterCount,
      minAirClearance: minClearance === Infinity ? null : minClearance,
      intrusionsCount: pavingIntrusions.length,
    },
    pavingIntrusions,
    repairCandidatePlan: {
      schema: 1,
      cancellable: true,
      note: '仅作候选差异供人工审核与 Rust 会话预览；绝不自动修改原世界、主墩、有效道路或保护区。',
      operations: repairCandidates,
      skipped: skippedProtected,
    },
  };
}
