// Bridge profile checker, broken-cable & hanging-suspender locator, and cancellable repair planner.
// Strictly read-only: NEVER mutates source worlds, piers, towers, protected boxes, or unknown columns.
import type {
  Box3,
  BridgeSpec,
  CableDiagnostic,
  ProfileInspectionResult,
  RepairOperation,
  Vec3,
  VoxelBlock,
} from './types';

const AIR_RE = /^(minecraft:)?(air|cave_air|void_air|structure_void)(?:\[.*\])?$/i;
const WATER_RE = /^(minecraft:)?(flowing_)?water(?:\[.*\])?$/i;
const CABLE_RE = /(chain|iron_bars|cobblestone_wall|stone_brick_wall|fence)/i;

function keyOf(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

function inBox(x: number, y: number, z: number, box: Box3): boolean {
  return (
    x >= box.min[0] &&
    x <= box.max[0] &&
    y >= box.min[1] &&
    y <= box.max[1] &&
    z >= box.min[2] &&
    z <= box.max[2]
  );
}

export interface ProfileInspectOptions {
  readonly expectedCableLine?: readonly Vec3[];
  readonly expectedSuspenders?: readonly Vec3[];
  readonly walkwayInteriorSamples?: readonly Vec3[];
  readonly walkwayRoofSamples?: readonly Vec3[];
  readonly knownColumns?: ReadonlySet<string>; // `${x},${z}`
}

/**
 * Inspect deck continuity, walkway interior vs roof ambiguity, under-bridge water/clearance,
 * broken suspension cables, and hanging suspenders. Emits cancellable repair previews strictly
 * within allowed editable volumes while skipping reserved/protected/unknown cells.
 */
export function inspectBridgeProfile(
  blocks: readonly VoxelBlock[],
  spec: BridgeSpec,
  options: ProfileInspectOptions = {},
): ProfileInspectionResult {
  const map = new Map<string, string>();
  for (const b of blocks) map.set(keyOf(b.x, b.y, b.z), b.state);

  const isAir = (x: number, y: number, z: number) => {
    const id = map.get(keyOf(x, y, z));
    return !id || AIR_RE.test(id);
  };
  const isWater = (x: number, y: number, z: number) => {
    const id = map.get(keyOf(x, y, z));
    return Boolean(id && WATER_RE.test(id));
  };
  const isSolid = (x: number, y: number, z: number) => !isAir(x, y, z) && !isWater(x, y, z);

  const deck = spec.volumes.deckEditableBox;
  const deckGaps: Vec3[] = [];
  for (let z = deck.min[2]; z <= deck.max[2]; z++) {
    for (let x = deck.min[0]; x <= deck.max[0]; x++) {
      if (!isSolid(x, deck.min[1], z)) {
        deckGaps.push([x, deck.min[1], z]);
      }
    }
  }

  // Water continuity & air clearance under deck.
  let waterCount = 0;
  let unknownWaterColumns = 0;
  let minAirClearance: number | null = null;
  for (let z = deck.min[2]; z <= deck.max[2]; z++) {
    for (let x = deck.min[0]; x <= deck.max[0]; x++) {
      if (options.knownColumns && !options.knownColumns.has(`${x},${z}`)) {
        unknownWaterColumns += 1;
        continue;
      }
      if (isWater(x, spec.waterY, z)) {
        waterCount += 1;
        let air = 0;
        for (let y = spec.waterY + 1; y < deck.min[1]; y++) {
          if (isAir(x, y, z)) air += 1;
          else break;
        }
        minAirClearance = minAirClearance === null ? air : Math.min(minAirClearance, air);
      }
    }
  }

  const diagnostics: CableDiagnostic[] = [];
  const repairCandidates: RepairOperation[] = [];
  const skippedReserved: { coord: Vec3; reason: string }[] = [];

  const reservedHit = (coord: Vec3) =>
    spec.reserved.find((r) => inBox(coord[0], coord[1], coord[2], r.box));

  // Distinguish walkway interior from roof top — never report walkable from roof alone.
  const interiorSamples = options.walkwayInteriorSamples ?? [];
  const roofSamples = options.walkwayRoofSamples ?? [];
  let walkwayInteriorStatus: ProfileInspectionResult['walkwayInteriorStatus'] = 'unknown';
  if (interiorSamples.length === 0) {
    diagnostics.push({
      kind: 'unknown_evidence',
      coords: [0, deck.min[1] + 10, 0],
      severity: 'warning',
      evidenceStatus: 'unknown',
      message: '缺少高架廊道内部净空采样，不能仅凭廊顶方块推定可通行',
    });
  } else {
    const blocked = interiorSamples.some(([x, y, z]) => isSolid(x, y, z) || isSolid(x, y + 1, z));
    walkwayInteriorStatus = blocked ? 'observed_blocked' : 'observed_open';
    if (blocked) {
      diagnostics.push({
        kind: 'walkway_roof_ambiguity',
        coords: interiorSamples[0]!,
        severity: 'warning',
        evidenceStatus: 'observed',
        message: '高架廊道内部存在实心阻挡（与廊顶表层不同），请勿将其标为可通行',
      });
    }
  }
  const walkwayRoofSeparateFromInterior =
    roofSamples.length > 0 && interiorSamples.length > 0
      ? roofSamples.some((r, i) => interiorSamples[i] && r[1] !== interiorSamples[i]![1])
      : true;

  // Detect broken suspension cables.
  for (const coord of options.expectedCableLine ?? []) {
    const [x, y, z] = coord;
    const state = map.get(keyOf(x, y, z));
    if (!state || AIR_RE.test(state) || !CABLE_RE.test(state)) {
      diagnostics.push({
        kind: 'broken_cable',
        coords: coord,
        severity: 'error',
        evidenceStatus: 'observed',
        message: `主悬索断点 (${x},${y},${z})`,
      });
      const hit = reservedHit(coord);
      if (hit) {
        skippedReserved.push({ coord, reason: `位于保留区「${hit.reason}」内，跳过修复` });
      } else {
        repairCandidates.push({
          coord,
          previous: state ?? null,
          blockState: 'minecraft:chain',
          cancellable: true,
          reason: '补齐悬索断点（仅预览候选，需用户确认）',
        });
      }
    }
  }

  // Detect hanging suspenders detached from upper cable or lower deck.
  for (const coord of options.expectedSuspenders ?? []) {
    const [x, y, z] = coord;
    const here = map.get(keyOf(x, y, z));
    const above = map.get(keyOf(x, y + 1, z));
    const below = map.get(keyOf(x, y - 1, z));
    const hereIsCable = Boolean(here && CABLE_RE.test(here));
    const detached = hereIsCable && (!above || AIR_RE.test(above) || !below || AIR_RE.test(below));
    if (detached) {
      diagnostics.push({
        kind: 'hanging_suspender',
        coords: coord,
        severity: 'error',
        evidenceStatus: 'observed',
        message: `悬空吊杆 (${x},${y},${z}) 未同时连接上索与下桥面`,
      });
      const target: Vec3 = !above || AIR_RE.test(above) ? [x, y + 1, z] : [x, y - 1, z];
      const hit = reservedHit(target);
      if (hit) {
        skippedReserved.push({ coord: target, reason: `位于保留区「${hit.reason}」内，跳过修复` });
      } else {
        repairCandidates.push({
          coord: target,
          previous: map.get(keyOf(target[0], target[1], target[2])) ?? null,
          blockState: 'minecraft:iron_bars',
          cancellable: true,
          reason: '连接悬空吊杆锚点（仅预览候选，需用户确认）',
        });
      }
    }
  }

  return {
    deckContinuous: deckGaps.length === 0,
    deckGaps,
    walkwayInteriorStatus,
    walkwayRoofSeparateFromInterior,
    waterCount,
    minAirClearance,
    unknownWaterColumns,
    diagnostics,
    repairCandidates,
    skippedReserved,
    playerWalkability: 'unverified_requires_client',
  };
}
