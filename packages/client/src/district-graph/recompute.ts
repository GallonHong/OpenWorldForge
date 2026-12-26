import type {
  ApprovedBridgeTransition,
  BacktrackRecord,
  Bounds3,
  DistrictConflict,
  DistrictDiffResult,
  DistrictGraphInput,
  DistrictNodeId,
  DistrictRunResult,
  DistrictSnapshot,
  NodeTrace,
  OwnerKind,
  PreviewResolution,
  RunOptions,
  Vec3,
  WorldCell,
} from './types';

export const RIVERBEND_GRAPH_VERSION = 'riverbend-district-v1';
export const RIVERBEND_RULE_VERSION = 'prd009-d05-d08-v1';
export const EXPECTED_BRIDGE_TRANSITION: readonly number[] = [7, 7, 7, 9, 9, 9, 9, 9];

const BASE_ROAD_X = -10;
const BASE_ROAD_Z_MIN = -6;
const BASE_ROAD_Z_MAX = 6;
const BASE_RIDGE_X = 24;
const DEFAULT_BOUNDS: Bounds3 = {
  min: [-48, 58, -32],
  max: [48, 84, 32],
};

export function cellKey(pos: Vec3): string {
  return `${pos[0]},${pos[1]},${pos[2]}`;
}

export function inBounds(pos: Vec3, bounds: Bounds3): boolean {
  return (
    pos[0] >= bounds.min[0] &&
    pos[0] <= bounds.max[0] &&
    pos[1] >= bounds.min[1] &&
    pos[1] <= bounds.max[1] &&
    pos[2] >= bounds.min[2] &&
    pos[2] <= bounds.max[2]
  );
}

function pageKey(pos: Vec3): string {
  return `${Math.floor(pos[0] / 16)},${Math.floor(pos[1] / 16)},${Math.floor(pos[2] / 16)}`;
}

function sortKeys(keys: Iterable<string>): string[] {
  return [...new Set(keys)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function sortCoords(coords: readonly Vec3[]): Vec3[] {
  const seen = new Set<string>();
  const out: Vec3[] = [];
  for (const pos of coords) {
    const k = cellKey(pos);
    if (!seen.has(k)) {
      seen.add(k);
      out.push([pos[0], pos[1], pos[2]]);
    }
  }
  out.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return out;
}

function canonicalStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalStringify).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function cloneCells(cells: Record<string, WorldCell>): Record<string, WorldCell> {
  const copy: Record<string, WorldCell> = {};
  for (const key of sortKeys(Object.keys(cells))) {
    const c = cells[key]!;
    copy[key] = {
      pos: [c.pos[0], c.pos[1], c.pos[2]],
      block: c.block,
      owner: c.owner,
      assetId: c.assetId,
      nodeId: c.nodeId,
    };
  }
  return copy;
}

function extractOwnership(cells: Record<string, WorldCell>): Record<string, OwnerKind> {
  const out: Record<string, OwnerKind> = {};
  for (const key of sortKeys(Object.keys(cells))) {
    out[key] = cells[key]!.owner;
  }
  return out;
}

function extractInstanceIds(cells: Record<string, WorldCell>): string[] {
  return sortKeys(Object.values(cells).map((c) => c.assetId));
}

export function createRiverbendDistrictFixture(
  overrides: Partial<DistrictGraphInput> = {},
): DistrictGraphInput {
  const base: DistrictGraphInput = {
    graphVersion: RIVERBEND_GRAPH_VERSION,
    ruleVersion: RIVERBEND_RULE_VERSION,
    seed: '1898',
    generation: 1,
    cancelled: false,
    allowedWriteBounds: DEFAULT_BOUNDS,
    roadOffsetX: 0,
    ridgeOffsetX: 0,
    pavingMaterial: 'minecraft:cobblestone',
    pavingColor: 'slate',
    bridge: {
      assetId: 'harbor-bridge',
      deckMin: [-5, 68, -8],
      deckMax: [5, 68, 8],
      waterY: 60,
      minAirBelow: 7,
      leftSidewalk: 2,
      rightSidewalk: 2,
      outerCarriageway: 9,
      innerCarriageway: 7,
      approachLength: 8,
      lockedLampPos: [0, 70, 0],
      lockedLampStyle: 'gas',
      towerPosts: [
        [-5, 69, -8],
        [5, 69, -8],
        [-5, 69, 8],
        [5, 69, 8],
      ],
    },
    plots: [
      {
        id: 'plot-shop-north',
        locked: false,
        facadeWidth: 29,
        candidates: [
          {
            id: 'north-optimal-blocking',
            anchor: [-6, 64, -4],
            blocksAccessCorridor: true,
            localCost: 10,
          },
          {
            id: 'north-alt-clear',
            anchor: [-4, 64, -4],
            blocksAccessCorridor: false,
            localCost: 14,
          },
        ],
      },
      {
        id: 'plot-shop-south',
        locked: false,
        facadeWidth: 29,
        candidates: [
          {
            id: 'south-main',
            anchor: [-4, 64, 4],
            blocksAccessCorridor: false,
            localCost: 12,
          },
        ],
      },
    ],
    sharedEntranceCoords: [
      [-6, 0],
      [-5, 0],
      [-4, 0],
    ],
    manualPorchCells: [[-17, 64, -1]],
    manualTreeCells: [
      [36, 64, 18],
      [36, 65, 18],
      [36, 66, 18],
    ],
  };

  return {
    ...base,
    ...overrides,
    bridge: {
      ...base.bridge,
      ...(overrides.bridge ?? {}),
    },
    plots: overrides.plots ?? base.plots,
  };
}

export function validateDistrictInput(input: Partial<DistrictGraphInput>): DistrictConflict[] {
  const missingFields: string[] = [];
  if (!input.graphVersion) missingFields.push('graphVersion');
  if (!input.ruleVersion) missingFields.push('ruleVersion');
  if (!input.seed) missingFields.push('seed');
  if (typeof input.generation !== 'number' || !Number.isFinite(input.generation)) {
    missingFields.push('generation');
  }
  if (!input.allowedWriteBounds) missingFields.push('allowedWriteBounds');
  if (!input.bridge) missingFields.push('bridge');
  if (!input.plots || input.plots.length !== 2) missingFields.push('plots[2]');
  if (!input.pavingMaterial) missingFields.push('pavingMaterial');
  if (!input.pavingColor) missingFields.push('pavingColor');
  if (!Array.isArray(input.sharedEntranceCoords) || input.sharedEntranceCoords.length === 0) {
    missingFields.push('sharedEntranceCoords');
  }
  if (!Array.isArray(input.manualPorchCells)) missingFields.push('manualPorchCells');
  if (!Array.isArray(input.manualTreeCells)) missingFields.push('manualTreeCells');

  if (missingFields.length === 0) return [];
  return [
    {
      code: 'missing_inputs',
      nodeId: 'terrain_snapshot',
      message: `缺少必需输入字段：${missingFields.join(', ')}`,
      coords: [],
      missingFields,
      suggestion: '补齐契约规定字段后再运行街区生成图。',
    },
  ];
}

/**
 * Fixed contract fixtures for approved approach slices (matching Rust Transition::fit/at review).
 * District graph consumes these slices instead of re-implementing road transition math.
 */
export const APPROVED_BRIDGE_TRANSITIONS: Readonly<Record<string, ApprovedBridgeTransition>> =
  Object.freeze({
    '9->7': {
      ok: true,
      outerCarriageway: 9,
      innerCarriageway: 7,
      requiredApproach: 8,
      widthsFromOpening: [7, 7, 7, 9, 9, 9, 9, 9],
      source: 'contract:p1-18-rust-verified',
    },
    '11->7': {
      ok: true,
      outerCarriageway: 11,
      innerCarriageway: 7,
      requiredApproach: 8,
      widthsFromOpening: [7, 9, 9, 9, 9, 11, 11, 11],
      source: 'contract:p1-18-rust-verified',
    },
  });

/**
 * Validates and consumes an approved road-to-bridge approach slice without re-implementing
 * the taper algorithm or stretching the transition past `requiredApproach`.
 */
export function consumeApprovedBridgeTransition(
  outerCarriageway: number,
  innerCarriageway: number,
  approachLength: number,
  injected?: ApprovedBridgeTransition,
):
  | { ok: true; widths: number[]; requiredApproach: number; source: string }
  | {
      ok: false;
      code: 'half_block_shift' | 'short_approach' | 'missing_approved_slice';
      reason: string;
    } {
  if (innerCarriageway <= 0 || outerCarriageway < innerCarriageway) {
    return {
      ok: false,
      code: 'short_approach',
      reason: `桥梁内宽 ${innerCarriageway} 或外宽 ${outerCarriageway} 参数非法`,
    };
  }
  if ((outerCarriageway - innerCarriageway) % 2 !== 0) {
    return {
      ok: false,
      code: 'half_block_shift',
      reason: `外宽 ${outerCarriageway} 与内宽 ${innerCarriageway} 差值为奇数，存在半格偏移冲突 (half_block_shift)`,
    };
  }
  if (outerCarriageway === innerCarriageway) {
    return {
      ok: true,
      widths: new Array(Math.max(0, approachLength)).fill(outerCarriageway),
      requiredApproach: 0,
      source: 'contract:constant-width',
    };
  }

  const slice = injected ?? APPROVED_BRIDGE_TRANSITIONS[`${outerCarriageway}->${innerCarriageway}`];
  if (!slice) {
    return {
      ok: false,
      code: 'missing_approved_slice',
      reason: `缺少 ${outerCarriageway}→${innerCarriageway} 的已批准引道切片契约，街区图拒绝自行猜测过渡公式`,
    };
  }
  if (!slice.ok) {
    return { ok: false, code: slice.code, reason: slice.reason };
  }
  if (
    slice.outerCarriageway !== outerCarriageway ||
    slice.innerCarriageway !== innerCarriageway ||
    slice.widthsFromOpening.length !== slice.requiredApproach
  ) {
    return {
      ok: false,
      code: 'missing_approved_slice',
      reason: `注入的引道切片与 ${outerCarriageway}→${innerCarriageway} 参数不一致`,
    };
  }
  if (approachLength < slice.requiredApproach) {
    return {
      ok: false,
      code: 'short_approach',
      reason: `可用引道 ${approachLength} 小于所需过渡长度 ${slice.requiredApproach}`,
    };
  }
  for (let i = 1; i < slice.widthsFromOpening.length; i++) {
    if (slice.widthsFromOpening[i]! < slice.widthsFromOpening[i - 1]!) {
      return {
        ok: false,
        code: 'missing_approved_slice',
        reason: '注入的引道切片宽度非单调递增',
      };
    }
  }
  // Never stretch the approved transition beyond requiredApproach; hold outerCarriageway past it.
  const tail = new Array(approachLength - slice.requiredApproach).fill(outerCarriageway);
  return {
    ok: true,
    widths: [...slice.widthsFromOpening, ...tail],
    requiredApproach: slice.requiredApproach,
    source: slice.source,
  };
}

/** Compatibility helper delegating directly to the approved slice consumer (no duplicated formula). */
export function fitBridgeTransitionWidths(
  outerCarriageway: number,
  innerCarriageway: number,
  approachLength: number,
  injected?: ApprovedBridgeTransition,
): number[] | null {
  const res = consumeApprovedBridgeTransition(
    outerCarriageway,
    innerCarriageway,
    approachLength,
    injected,
  );
  return res.ok ? res.widths : null;
}

export function rollbackToSnapshot(
  snapshot: DistrictSnapshot,
  mode: DistrictRunResult['mode'] = 'whole',
  conflicts: readonly DistrictConflict[] = [],
  nodeTraces: readonly NodeTrace[] = [],
): DistrictRunResult {
  const cells = cloneCells(snapshot.cells);
  return {
    ok: conflicts.length === 0,
    mode,
    generation: snapshot.generation,
    cancelled: false,
    recordHistory: false,
    rolledBack: conflicts.length > 0,
    bridgeTransitionWidths: [],
    cells,
    ownership: extractOwnership(cells),
    instanceIds: extractInstanceIds(cells),
    plotAnchors: { ...snapshot.plotAnchors },
    vegetationIds: [...snapshot.vegetationIds],
    nodeTraces,
    backtracks: [],
    conflicts,
    cacheHashes: {
      terrain_snapshot: '',
      road_corridor: '',
      bridge_transition: '',
      plot_siting: '',
      paving_style: '',
      vegetation_scatter: '',
    },
    snapshot: {
      ...snapshot,
      cells,
      plotAnchors: { ...snapshot.plotAnchors },
      vegetationIds: [...snapshot.vegetationIds],
    },
  };
}

function buildBaselineCells(input: DistrictGraphInput): Record<string, WorldCell> {
  if (input.baseline) return cloneCells(input.baseline.cells);
  const cells: Record<string, WorldCell> = {};
  for (const pos of input.manualPorchCells) {
    cells[cellKey(pos)] = {
      pos: [pos[0], pos[1], pos[2]],
      block: 'minecraft:spruce_planks',
      owner: 'protected',
      assetId: `porch:${cellKey(pos)}`,
      nodeId: 'terrain_snapshot',
    };
  }
  for (const pos of input.manualTreeCells) {
    cells[cellKey(pos)] = {
      pos: [pos[0], pos[1], pos[2]],
      block: pos[1] === 64 ? 'minecraft:oak_log' : 'minecraft:oak_leaves',
      owner: 'manual',
      assetId: `manual-tree:${cellKey(pos)}`,
      nodeId: 'vegetation_scatter',
    };
  }
  const lamp = input.bridge.lockedLampPos;
  cells[cellKey(lamp)] = {
    pos: [lamp[0], lamp[1], lamp[2]],
    block: `owf:lamp_${input.bridge.lockedLampStyle}`,
    owner: 'protected',
    assetId: `${input.bridge.assetId}:locked-lamp`,
    nodeId: 'bridge_transition',
  };
  for (let i = 0; i < input.bridge.towerPosts.length; i++) {
    const pos = input.bridge.towerPosts[i]!;
    cells[cellKey(pos)] = {
      pos: [pos[0], pos[1], pos[2]],
      block: 'minecraft:stone_brick_wall',
      owner: 'protected',
      assetId: `${input.bridge.assetId}:tower-${i}`,
      nodeId: 'bridge_transition',
    };
  }
  return cells;
}

function applyCellWrite(
  cells: Record<string, WorldCell>,
  cell: WorldCell,
  bounds: Bounds3,
  conflicts: DistrictConflict[],
): boolean {
  if (!inBounds(cell.pos, bounds)) {
    conflicts.push({
      code: 'write_out_of_bounds',
      nodeId: cell.nodeId,
      message: `节点 ${cell.nodeId} 写入越界：${cellKey(cell.pos)}`,
      coords: [cell.pos],
      suggestion: '扩大允许写入范围或收紧本次生成参数。',
    });
    return false;
  }
  const key = cellKey(cell.pos);
  const prev = cells[key];
  if (prev && (prev.owner === 'protected' || prev.owner === 'manual')) {
    if (prev.block !== cell.block || prev.owner !== cell.owner) {
      conflicts.push({
        code: 'protected_conflict',
        nodeId: cell.nodeId,
        message: `禁止覆盖${prev.owner === 'protected' ? '保护' : '手工'}格 ${key}`,
        coords: [cell.pos],
        suggestion: '保持保护/手工对象原样并避让其坐标。',
      });
      return false;
    }
    return true;
  }
  cells[key] = cell;
  return true;
}

function buildPartitions(
  cells: readonly WorldCell[],
  mode: DistrictRunResult['mode'],
  partitionOrder?: readonly string[],
): WorldCell[][] {
  if (mode === 'whole' || mode === 'cleared_cache') {
    return [[...cells]];
  }
  const map = new Map<string, WorldCell[]>();
  for (const c of cells) {
    const pk = pageKey(c.pos);
    const list = map.get(pk);
    if (list) list.push(c);
    else map.set(pk, [c]);
  }
  const keys = sortKeys(map.keys());
  let ordered: string[];
  if (partitionOrder && partitionOrder.length > 0) {
    const set = new Set(keys);
    ordered = partitionOrder.filter((k) => set.has(k));
    for (const k of keys) {
      if (!ordered.includes(k)) ordered.push(k);
    }
  } else if (mode === 'partition_shuffled') {
    ordered = [...keys].reverse();
  } else {
    ordered = keys;
  }
  return ordered.map((k) => map.get(k)!);
}

export function runDistrictGraph(
  input: DistrictGraphInput,
  options: RunOptions = {},
): DistrictRunResult {
  const mode = options.mode ?? 'whole';
  const prevCache =
    mode === 'cleared_cache'
      ? undefined
      : (options.previousCache as Record<DistrictNodeId, string> | undefined);

  const missingConflicts = validateDistrictInput(input);
  if (missingConflicts.length > 0) {
    const emptySnapshot: DistrictSnapshot = input.baseline ?? {
      version: input.graphVersion ?? 'unknown',
      seed: input.seed ?? 'unknown',
      generation: input.generation ?? 0,
      cells: {},
      plotAnchors: {},
      vegetationIds: [],
    };
    return rollbackToSnapshot(emptySnapshot, mode, missingConflicts, []);
  }

  if (input.cancelled) {
    const baseSnapshot: DistrictSnapshot = input.baseline ?? {
      version: input.graphVersion,
      seed: input.seed,
      generation: input.generation,
      cells: buildBaselineCells(input),
      plotAnchors: {},
      vegetationIds: [],
    };
    return {
      ...rollbackToSnapshot(baseSnapshot, mode, [], []),
      ok: false,
      cancelled: true,
      recordHistory: false,
      rolledBack: false,
    };
  }

  const baseCells = buildBaselineCells(input);
  const workingCells = cloneCells(baseCells);
  // Only remove previous generator-owned cells; manual and protected cells are untouched.
  for (const key of Object.keys(workingCells)) {
    if (workingCells[key]!.owner === 'generator') {
      delete workingCells[key];
    }
  }

  const proposed: WorldCell[] = [];
  const allConflicts: DistrictConflict[] = [];
  const backtracks: BacktrackRecord[] = [];
  const nodeTraces: NodeTrace[] = [];

  const cacheHashes: Record<DistrictNodeId, string> = {
    terrain_snapshot: canonicalStringify({
      seed: input.seed,
      ridgeOffsetX: input.ridgeOffsetX,
      porch: input.manualPorchCells,
    }),
    road_corridor: canonicalStringify({
      roadOffsetX: input.roadOffsetX,
      bridge: input.bridge.assetId,
    }),
    bridge_transition: canonicalStringify({
      bridge: input.bridge,
    }),
    plot_siting: canonicalStringify({
      plots: input.plots,
      roadOffsetX: input.roadOffsetX,
      sharedEntranceCoords: input.sharedEntranceCoords,
    }),
    paving_style: canonicalStringify({
      roadOffsetX: input.roadOffsetX,
      pavingMaterial: input.pavingMaterial,
      pavingColor: input.pavingColor,
    }),
    vegetation_scatter: canonicalStringify({
      seed: input.seed,
      roadOffsetX: input.roadOffsetX,
      ridgeOffsetX: input.ridgeOffsetX,
      trees: input.manualTreeCells,
    }),
  };

  // Node 1: terrain_snapshot
  const terrainRead = sortCoords([...input.manualPorchCells, [BASE_RIDGE_X, 72, 0]]);
  const ridgePos: Vec3 = [BASE_RIDGE_X + input.ridgeOffsetX, 72, 0];
  proposed.push({
    pos: ridgePos,
    block: 'minecraft:stone',
    owner: 'generator',
    assetId: 'terrain:ridge-crest',
    nodeId: 'terrain_snapshot',
  });
  const terrainChanged = sortCoords([ridgePos]);
  nodeTraces.push({
    nodeId: 'terrain_snapshot',
    label: '地形与手工覆盖快照',
    dependencies: [],
    readSet: terrainRead,
    changedCells: terrainChanged,
    allowedWriteBounds: input.allowedWriteBounds,
    candidates: [`ridge@${ridgePos[0]},${ridgePos[1]},${ridgePos[2]}`],
    rejectedCandidates: [],
    conflicts: [],
    cacheHit: prevCache?.terrain_snapshot === cacheHashes.terrain_snapshot,
    recomputed: prevCache?.terrain_snapshot !== cacheHashes.terrain_snapshot,
  });

  // Node 2: road_corridor
  const roadX = BASE_ROAD_X + input.roadOffsetX;
  const roadRead = sortCoords([[BASE_ROAD_X, 64, 0], ridgePos]);
  const roadChanged: Vec3[] = [];
  for (let z = BASE_ROAD_Z_MIN; z <= BASE_ROAD_Z_MAX; z++) {
    roadChanged.push([roadX, 63, z]);
    proposed.push({
      pos: [roadX, 63, z],
      block: 'minecraft:gravel',
      owner: 'generator',
      assetId: `road:subbase:${z}`,
      nodeId: 'road_corridor',
    });
  }
  nodeTraces.push({
    nodeId: 'road_corridor',
    label: '道路走廊与路床',
    dependencies: ['terrain_snapshot'],
    readSet: roadRead,
    changedCells: sortCoords(roadChanged),
    allowedWriteBounds: input.allowedWriteBounds,
    candidates: [`road-x=${roadX}`],
    rejectedCandidates: [],
    conflicts: [],
    cacheHit: prevCache?.road_corridor === cacheHashes.road_corridor,
    recomputed: prevCache?.road_corridor !== cacheHashes.road_corridor,
  });

  // Node 3: bridge_transition (D05)
  const bridgeConflicts: DistrictConflict[] = [];
  const transition = consumeApprovedBridgeTransition(
    input.bridge.outerCarriageway,
    input.bridge.innerCarriageway,
    input.bridge.approachLength,
    input.bridge.approvedTransition,
  );
  const bridgeWidths = transition.ok ? transition.widths : null;
  const bridgeRead = sortCoords([
    input.bridge.deckMin,
    input.bridge.deckMax,
    input.bridge.lockedLampPos,
    ...input.bridge.towerPosts,
  ]);
  const bridgeChanged: Vec3[] = [];
  if (!transition.ok) {
    bridgeConflicts.push({
      code: 'infeasible_bridge_approach',
      nodeId: 'bridge_transition',
      segment: `${transition.code}:approach_length=${input.bridge.approachLength}`,
      message: transition.reason,
      coords: [input.bridge.deckMin, input.bridge.deckMax],
      suggestion:
        transition.code === 'half_block_shift'
          ? '调整桥洞净宽与车行道宽度差值为偶数。'
          : '保留所需过渡长度或注入已批准引道切片。',
    });
  } else {
    // Check bridge clearance above water and preserve sidewalks + locked lamp.
    const airBelow = input.bridge.deckMin[1] - input.bridge.waterY - 1;
    if (airBelow < input.bridge.minAirBelow) {
      bridgeConflicts.push({
        code: 'infeasible_bridge_approach',
        nodeId: 'bridge_transition',
        segment: 'under_bridge_clearance',
        message: `桥下净空 ${airBelow} 小于最小净空 ${input.bridge.minAirBelow}`,
        coords: [[input.bridge.deckMin[0], input.bridge.waterY, input.bridge.deckMin[2]]],
        suggestion: '抬高桥面或保持现有水面高度。',
      });
    } else {
      // Write under-bridge water marker & sidewalks (each 2 blocks wide) without touching locked lamp or towers.
      const waterPos: Vec3 = [0, input.bridge.waterY, 0];
      bridgeChanged.push(waterPos);
      proposed.push({
        pos: waterPos,
        block: 'minecraft:water',
        owner: 'generator',
        assetId: `${input.bridge.assetId}:water`,
        nodeId: 'bridge_transition',
      });
      for (let s = 0; s < input.bridge.leftSidewalk; s++) {
        const pos: Vec3 = [input.bridge.deckMin[0] + s, input.bridge.deckMin[1], 0];
        bridgeChanged.push(pos);
        proposed.push({
          pos,
          block: 'minecraft:stone_brick_slab',
          owner: 'generator',
          assetId: `${input.bridge.assetId}:sidewalk-left-${s}`,
          nodeId: 'bridge_transition',
        });
      }
      for (let s = 0; s < input.bridge.rightSidewalk; s++) {
        const pos: Vec3 = [input.bridge.deckMax[0] - s, input.bridge.deckMax[1], 0];
        bridgeChanged.push(pos);
        proposed.push({
          pos,
          block: 'minecraft:stone_brick_slab',
          owner: 'generator',
          assetId: `${input.bridge.assetId}:sidewalk-right-${s}`,
          nodeId: 'bridge_transition',
        });
      }
      for (let i = 0; i < transition.widths.length; i++) {
        const pos: Vec3 = [0, input.bridge.deckMin[1], input.bridge.deckMin[2] + i];
        bridgeChanged.push(pos);
        proposed.push({
          pos,
          block: `owf:deck_width_${transition.widths[i]}`,
          owner: 'generator',
          assetId: `${input.bridge.assetId}:approach-${i}`,
          nodeId: 'bridge_transition',
        });
      }
    }
  }
  allConflicts.push(...bridgeConflicts);
  nodeTraces.push({
    nodeId: 'bridge_transition',
    label: '共用小桥过渡段',
    dependencies: ['road_corridor'],
    readSet: bridgeRead,
    changedCells: sortCoords(bridgeChanged),
    allowedWriteBounds: input.allowedWriteBounds,
    candidates: bridgeWidths ? [`widths:[${bridgeWidths.join(',')}]`] : [],
    rejectedCandidates: bridgeWidths ? [] : [`approach=${input.bridge.approachLength}`],
    conflicts: bridgeConflicts,
    cacheHit: prevCache?.bridge_transition === cacheHashes.bridge_transition,
    recomputed: prevCache?.bridge_transition !== cacheHashes.bridge_transition,
  });

  // Node 4: plot_siting (D06)
  const plotConflicts: DistrictConflict[] = [];
  const plotRejected: string[] = [];
  const plotAnchors: Record<string, Vec3> = {};
  const [plotA, plotB] = input.plots;
  const plotRead = sortCoords([
    ...input.sharedEntranceCoords.map(([x, z]): Vec3 => [x, 64, z]),
    roadChanged[0] ?? [roadX, 64, 0],
  ]);
  const plotChanged: Vec3[] = [];

  for (const plot of [plotA, plotB]) {
    if (plot.facadeWidth % 2 === 0) {
      plotConflicts.push({
        code: 'even_facade_center_conflict',
        nodeId: 'plot_siting',
        message: `地块 ${plot.id} 立面宽 ${plot.facadeWidth} 为偶数，无法精确居中单格门洞（禁止擅自偏移门洞）`,
        coords: plot.candidates.map((c) => c.anchor),
        suggestion: '将立面宽度改为奇数（如 29 格）或显式指定双格门洞。',
      });
    }
  }

  const orderedA = [...plotA.candidates].sort(
    (x, y) => x.localCost - y.localCost || (x.id < y.id ? -1 : 1),
  );
  const chosenA = plotA.locked
    ? (plotA.candidates.find((c) => c.id === plotA.selectedCandidateId) ?? orderedA[0]!)
    : orderedA[0]!;
  let resolvedA = chosenA;
  if (chosenA.blocksAccessCorridor) {
    if (plotA.locked) {
      plotConflicts.push({
        code: 'shared_access_conflict',
        nodeId: 'plot_siting',
        message: `已锁定地块 ${plotA.id} 候选 ${chosenA.id} 阻塞与 ${plotB.id} 共享的唯一入口通道`,
        coords: input.sharedEntranceCoords.map(([x, z]): Vec3 => [x, 64, z]),
        suggestion: '解锁地块或切换至不阻塞通道的备选候选后重算。',
      });
      plotRejected.push(chosenA.id);
    } else {
      const fallback = orderedA.find((c) => !c.blocksAccessCorridor);
      if (fallback) {
        backtracks.push({
          plotId: plotA.id,
          rejectedCandidateId: chosenA.id,
          reason: 'blocks_shared_entrance_corridor',
          fallbackCandidateId: fallback.id,
        });
        plotRejected.push(chosenA.id);
        resolvedA = fallback;
      } else {
        plotConflicts.push({
          code: 'shared_access_conflict',
          nodeId: 'plot_siting',
          message: `地块 ${plotA.id} 所有候选均阻塞共享入口通道`,
          coords: input.sharedEntranceCoords.map(([x, z]): Vec3 => [x, 64, z]),
          suggestion: '调整通道或扩大地块选区。',
        });
      }
    }
  }

  const orderedB = [...plotB.candidates].sort(
    (x, y) => x.localCost - y.localCost || (x.id < y.id ? -1 : 1),
  );
  const resolvedB = plotB.locked
    ? (plotB.candidates.find((c) => c.id === plotB.selectedCandidateId) ?? orderedB[0]!)
    : orderedB[0]!;

  for (const [plot, cand] of [
    [plotA, resolvedA],
    [plotB, resolvedB],
  ] as const) {
    plotAnchors[plot.id] = [cand.anchor[0], cand.anchor[1], cand.anchor[2]];
    plotChanged.push(cand.anchor);
    proposed.push({
      pos: cand.anchor,
      block: 'minecraft:oak_planks',
      owner: 'generator',
      assetId: `plot:${plot.id}`,
      nodeId: 'plot_siting',
    });
  }
  allConflicts.push(...plotConflicts);
  nodeTraces.push({
    nodeId: 'plot_siting',
    label: '双地块联合选址与门宽校验',
    dependencies: ['road_corridor', 'bridge_transition'],
    readSet: plotRead,
    changedCells: sortCoords(plotChanged),
    allowedWriteBounds: input.allowedWriteBounds,
    candidates: [...plotA.candidates, ...plotB.candidates].map((c) => c.id),
    rejectedCandidates: plotRejected,
    conflicts: plotConflicts,
    cacheHit: prevCache?.plot_siting === cacheHashes.plot_siting,
    recomputed: prevCache?.plot_siting !== cacheHashes.plot_siting,
  });

  // Node 5: paving_style (D07 recolor-only leaves building anchors untouched)
  const pavingChanged: Vec3[] = [];
  for (let z = BASE_ROAD_Z_MIN; z <= BASE_ROAD_Z_MAX; z++) {
    const pos: Vec3 = [roadX, 64, z];
    pavingChanged.push(pos);
    proposed.push({
      pos,
      block: `${input.pavingMaterial}[color=${input.pavingColor}]`,
      owner: 'generator',
      assetId: `paving:${z}`,
      nodeId: 'paving_style',
    });
  }
  nodeTraces.push({
    nodeId: 'paving_style',
    label: '路面铺装材质与配色',
    dependencies: ['road_corridor'],
    readSet: sortCoords(roadChanged),
    changedCells: sortCoords(pavingChanged),
    allowedWriteBounds: input.allowedWriteBounds,
    candidates: [`${input.pavingMaterial}:${input.pavingColor}`],
    rejectedCandidates: [],
    conflicts: [],
    cacheHit: prevCache?.paving_style === cacheHashes.paving_style,
    recomputed: prevCache?.paving_style !== cacheHashes.paving_style,
  });

  // Node 6: vegetation_scatter
  const vegIds: string[] = [];
  const vegChanged: Vec3[] = [];
  const candidateVeg: Vec3[] = [
    [roadX + 3, 64, -5],
    [ridgePos[0] + 2, 64, 5],
  ];
  for (let i = 0; i < candidateVeg.length; i++) {
    const pos = candidateVeg[i]!;
    const assetId = `veg:generated-${i}`;
    vegIds.push(assetId);
    vegChanged.push(pos);
    proposed.push({
      pos,
      block: 'minecraft:spruce_sapling',
      owner: 'generator',
      assetId,
      nodeId: 'vegetation_scatter',
    });
  }
  nodeTraces.push({
    nodeId: 'vegetation_scatter',
    label: '植被避让与散布',
    dependencies: ['terrain_snapshot', 'road_corridor', 'plot_siting'],
    readSet: sortCoords([...input.manualTreeCells, ...plotChanged]),
    changedCells: sortCoords(vegChanged),
    allowedWriteBounds: input.allowedWriteBounds,
    candidates: vegIds,
    rejectedCandidates: [],
    conflicts: [],
    cacheHit: prevCache?.vegetation_scatter === cacheHashes.vegetation_scatter,
    recomputed: prevCache?.vegetation_scatter !== cacheHashes.vegetation_scatter,
  });

  // Deduplicate proposed writes by canonical coordinate key to ensure deterministic partitioning.
  const dedupMap = new Map<string, WorldCell>();
  for (const c of proposed) {
    dedupMap.set(cellKey(c.pos), c);
  }
  const canonicalWrites = sortKeys(dedupMap.keys()).map((k) => dedupMap.get(k)!);

  const partitions = buildPartitions(canonicalWrites, mode, options.partitionOrder);
  for (const part of partitions) {
    for (const c of part) {
      applyCellWrite(workingCells, c, input.allowedWriteBounds, allConflicts);
    }
  }

  // Always preserve baseline manual & protected cells intact.
  const hasConflicts = allConflicts.length > 0;
  if (hasConflicts) {
    const baseSnapshot: DistrictSnapshot = input.baseline ?? {
      version: input.graphVersion,
      seed: input.seed,
      generation: input.generation,
      cells: baseCells,
      plotAnchors: {},
      vegetationIds: [],
    };
    return {
      ...rollbackToSnapshot(baseSnapshot, mode, allConflicts, nodeTraces),
      bridgeTransitionWidths: bridgeWidths ?? [],
      backtracks,
      cacheHashes,
    };
  }

  const finalCells = cloneCells(workingCells);
  const snapshot: DistrictSnapshot = {
    version: input.graphVersion,
    seed: input.seed,
    generation: input.generation,
    cells: cloneCells(finalCells),
    plotAnchors: { ...plotAnchors },
    vegetationIds: [...vegIds],
  };

  return {
    ok: true,
    mode,
    generation: input.generation,
    cancelled: false,
    recordHistory: true,
    rolledBack: false,
    bridgeTransitionWidths: bridgeWidths ?? [],
    cells: finalCells,
    ownership: extractOwnership(finalCells),
    instanceIds: extractInstanceIds(finalCells),
    plotAnchors,
    vegetationIds: vegIds,
    nodeTraces,
    backtracks,
    conflicts: [],
    cacheHashes,
    snapshot,
  };
}

export function diffDistrictRuns(a: DistrictRunResult, b: DistrictRunResult): DistrictDiffResult {
  const blockDiffs: string[] = [];
  const ownershipDiffs: string[] = [];
  const allKeys = sortKeys([...Object.keys(a.cells), ...Object.keys(b.cells)]);
  for (const key of allKeys) {
    const ca = a.cells[key];
    const cb = b.cells[key];
    if (!ca || !cb || ca.block !== cb.block || ca.assetId !== cb.assetId) {
      blockDiffs.push(key);
    }
    if (a.ownership[key] !== b.ownership[key]) {
      ownershipDiffs.push(key);
    }
  }
  const instanceDiffs =
    canonicalStringify(a.instanceIds) === canonicalStringify(b.instanceIds) ? [] : ['instanceIds'];
  const conflictDiffs =
    canonicalStringify(a.conflicts.map((c) => `${c.code}:${c.nodeId}:${c.message}`)) ===
    canonicalStringify(b.conflicts.map((c) => `${c.code}:${c.nodeId}:${c.message}`))
      ? []
      : ['conflicts'];
  const anchorDiffs: string[] = [];
  for (const k of sortKeys([...Object.keys(a.plotAnchors), ...Object.keys(b.plotAnchors)])) {
    if (canonicalStringify(a.plotAnchors[k]) !== canonicalStringify(b.plotAnchors[k])) {
      anchorDiffs.push(k);
    }
  }
  return {
    identical:
      blockDiffs.length === 0 &&
      ownershipDiffs.length === 0 &&
      instanceDiffs.length === 0 &&
      conflictDiffs.length === 0 &&
      anchorDiffs.length === 0,
    blockDiffs,
    ownershipDiffs,
    instanceDiffs,
    conflictDiffs,
    anchorDiffs,
  };
}

export function resolvePreviewResult(
  activeGeneration: number,
  incoming: DistrictRunResult,
): PreviewResolution {
  if (incoming.cancelled) {
    return {
      accepted: false,
      reason: 'cancelled',
      activeGeneration,
      result: {
        ...incoming,
        recordHistory: false,
      },
    };
  }
  if (incoming.generation < activeGeneration) {
    return {
      accepted: false,
      reason: 'stale_generation',
      activeGeneration,
      result: {
        ...incoming,
        ok: false,
        recordHistory: false,
        conflicts: [
          ...incoming.conflicts,
          {
            code: 'stale_generation',
            nodeId: 'terrain_snapshot',
            message: `丢弃迟到旧请求（generation=${incoming.generation} < 当前=${activeGeneration}）`,
            coords: [],
          },
        ],
      },
    };
  }
  return {
    accepted: true,
    activeGeneration: incoming.generation,
    result: incoming,
  };
}
