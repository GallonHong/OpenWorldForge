// Rule presets, weight validation, deterministic scoring, and seed-1898 river valley fixtures.
import type {
  ScoredCandidate,
  SuitabilityCandidateInput,
  SuitabilityEvaluationResult,
  SuitabilityWeights,
  TerrainFactSnapshot,
} from './types';

export const MAX_RULE_WEIGHT = 100;
export const MAX_DISTANCE_TO_ROAD = 65_536;
export const MAX_EARTHWORK_CELLS = 1_048_576;
const I32_MIN = -2_147_483_648;
const I32_MAX = 2_147_483_647;

function validateCandidateFacts(c: SuitabilityCandidateInput): string | null {
  if (
    !Array.isArray(c.anchor) ||
    c.anchor.length !== 3 ||
    !c.anchor.every((v) => Number.isSafeInteger(v) && v >= I32_MIN && v <= I32_MAX)
  ) {
    return `候选 ${c.id} 锚点坐标非法（anchor=${JSON.stringify(c.anchor)}，须为 i32 安全整数三元组）`;
  }
  if (
    typeof c.distanceToRoad !== 'number' ||
    !Number.isFinite(c.distanceToRoad) ||
    c.distanceToRoad < 0 ||
    c.distanceToRoad > MAX_DISTANCE_TO_ROAD
  ) {
    return `候选 ${c.id} 在 [${c.anchor.join(', ')}] 的 distanceToRoad=${String(c.distanceToRoad)} 非法（须为 0..${MAX_DISTANCE_TO_ROAD} 有限数）`;
  }
  if (
    typeof c.earthworkCells !== 'number' ||
    !Number.isFinite(c.earthworkCells) ||
    c.earthworkCells < 0 ||
    c.earthworkCells > MAX_EARTHWORK_CELLS
  ) {
    return `候选 ${c.id} 在 [${c.anchor.join(', ')}] 的 earthworkCells=${String(c.earthworkCells)} 非法（须为 0..${MAX_EARTHWORK_CELLS} 有限数）`;
  }
  return null;
}

export const SUITABILITY_PRESETS: Readonly<Record<'warehouse' | 'residence', SuitabilityWeights>> =
  Object.freeze({
    warehouse: {
      id: 'warehouse',
      label: '仓库预设（低挖填优先）',
      distanceWeight: 3,
      earthworkWeight: 2,
    },
    residence: {
      id: 'residence',
      label: '住宅预设（近路优先）',
      distanceWeight: 8,
      earthworkWeight: 2,
    },
  });

export const S1898_HAND_CANDIDATES: readonly SuitabilityCandidateInput[] = Object.freeze([
  {
    id: 'A',
    label: '候选 A（河湾平地）',
    anchor: [-10, 64, -4],
    distanceToRoad: 4,
    earthworkCells: 0,
    protectedConflicts: [],
  },
  {
    id: 'B',
    label: '候选 B（临路微坡）',
    anchor: [-4, 65, -2],
    distanceToRoad: 2,
    earthworkCells: 6,
    protectedConflicts: [],
  },
  {
    id: 'C',
    label: '候选 C（覆盖保护石阶）',
    anchor: [-17, 64, -1],
    distanceToRoad: 1,
    earthworkCells: 0,
    protectedConflicts: [[-17, 64, -1]],
  },
]);

export function createRiverValleyFactSnapshot(): TerrainFactSnapshot {
  const cells = [];
  for (let x = -20; x <= -1; x++) {
    for (let z = -8; z <= 7; z++) {
      // Simulate unknown unloaded column at (-20, -8) to prove unknowns never become height 0.
      if (x === -20 && z === -8) {
        cells.push({ x, z, groundY: null, waterY: null, slope: null, protectedConflict: false });
        continue;
      }
      const isPorch = x === -17 && z === -1;
      const groundY = x > -6 ? 63 : 64 + Math.max(0, Math.floor((-12 - x) / 4));
      cells.push({
        x,
        z,
        groundY,
        waterY: groundY <= 63 ? 63 : null,
        slope: x > -6 ? 0.25 : 0.5,
        protectedConflict: isPorch,
      });
    }
  }
  return {
    snapshotVersion: 1,
    coordinateSpace: 'world_xz',
    units: { distance: 'blocks', earthwork: 'blocks', slope: 'blocks/block' },
    validRange: { min: [-20, -8], max: [-1, 7] },
    readOnly: true,
    cells,
  };
}

/**
 * Validates weights (rejects negative, non-finite, or inflated weights > 100)
 * and ranks eligible candidates by `wD * D + wF * F` ascending with lexical ID tie-break.
 * Strictly read-only: NEVER writes to the world or mutates candidate inputs.
 */
export function evaluateSuitability(
  candidates: readonly SuitabilityCandidateInput[],
  weights: SuitabilityWeights,
): SuitabilityEvaluationResult {
  const { distanceWeight: wD, earthworkWeight: wF } = weights;
  if (
    !Number.isFinite(wD) ||
    !Number.isFinite(wF) ||
    wD < 0 ||
    wF < 0 ||
    wD > MAX_RULE_WEIGHT ||
    wF > MAX_RULE_WEIGHT
  ) {
    return {
      ok: false,
      readOnly: true,
      error: `权重必须为 0..${MAX_RULE_WEIGHT} 之间的有限数值（拒绝异常或刷高权重）`,
      ranked: [],
      excluded: [],
      winnerId: null,
      weights,
    };
  }

  const ranked: ScoredCandidate[] = [];
  const excluded: ScoredCandidate[] = [];
  for (const c of candidates) {
    const factError = validateCandidateFacts(c);
    if (factError) {
      excluded.push({
        id: c.id,
        label: c.label,
        anchor: c.anchor,
        eligible: false,
        distanceCost: 0,
        earthworkCost: 0,
        totalScore: null,
        excludeCode: 'invalid_spatial_fact',
        excludeReason: factError,
        conflictCoords: Array.isArray(c.anchor) && c.anchor.length === 3 ? [c.anchor] : [],
      });
      continue;
    }
    if (c.protectedConflicts.length > 0) {
      excluded.push({
        id: c.id,
        label: c.label,
        anchor: c.anchor,
        eligible: false,
        distanceCost: c.distanceToRoad * wD,
        earthworkCost: c.earthworkCells * wF,
        totalScore: null,
        excludeCode: 'protected_conflict',
        excludeReason: `覆盖受保护坐标（首个 [${c.protectedConflicts[0]!.join(', ')}]）`,
        conflictCoords: c.protectedConflicts,
      });
      continue;
    }
    const distanceCost = c.distanceToRoad * wD;
    const earthworkCost = c.earthworkCells * wF;
    const totalScore = distanceCost + earthworkCost;
    if (
      !Number.isFinite(distanceCost) ||
      !Number.isFinite(earthworkCost) ||
      !Number.isFinite(totalScore) ||
      totalScore < 0
    ) {
      excluded.push({
        id: c.id,
        label: c.label,
        anchor: c.anchor,
        eligible: false,
        distanceCost: 0,
        earthworkCost: 0,
        totalScore: null,
        excludeCode: 'invalid_spatial_fact',
        excludeReason: `候选 ${c.id} 在 [${c.anchor.join(', ')}] 计算代价非法`,
        conflictCoords: [c.anchor],
      });
      continue;
    }
    ranked.push({
      id: c.id,
      label: c.label,
      anchor: c.anchor,
      eligible: true,
      distanceCost,
      earthworkCost,
      totalScore,
      conflictCoords: [],
    });
  }

  ranked.sort((a, b) => a.totalScore! - b.totalScore! || a.id.localeCompare(b.id));
  excluded.sort((a, b) => a.id.localeCompare(b.id));

  return {
    ok: true,
    readOnly: true,
    ranked,
    excluded,
    winnerId: ranked[0]?.id ?? null,
    weights,
  };
}
