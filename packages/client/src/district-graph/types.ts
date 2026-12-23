export type Vec3 = readonly [number, number, number];
export type XZ = readonly [number, number];

export type OwnerKind = 'generator' | 'manual' | 'protected';

export type DistrictNodeId =
  | 'terrain_snapshot'
  | 'road_corridor'
  | 'bridge_transition'
  | 'plot_siting'
  | 'paving_style'
  | 'vegetation_scatter';

export type DistrictConflictCode =
  | 'missing_inputs'
  | 'write_out_of_bounds'
  | 'protected_conflict'
  | 'infeasible_bridge_approach'
  | 'shared_access_conflict'
  | 'even_facade_center_conflict'
  | 'stale_generation';

export type ExecutionMode = 'whole' | 'partition_forward' | 'partition_shuffled' | 'cleared_cache';

export interface Bounds3 {
  min: Vec3;
  max: Vec3;
}

export interface WorldCell {
  pos: Vec3;
  block: string;
  owner: OwnerKind;
  assetId: string;
  nodeId: DistrictNodeId;
}

export interface DistrictConflict {
  code: DistrictConflictCode;
  nodeId: DistrictNodeId;
  message: string;
  coords: readonly Vec3[];
  segment?: string;
  suggestion?: string;
  missingFields?: readonly string[];
}

export interface BacktrackRecord {
  plotId: string;
  rejectedCandidateId: string;
  reason: string;
  fallbackCandidateId: string;
}

export interface PlotCandidate {
  id: string;
  anchor: Vec3;
  blocksAccessCorridor: boolean;
  localCost: number;
}

export interface PlotSpec {
  id: string;
  locked: boolean;
  selectedCandidateId?: string;
  candidates: readonly PlotCandidate[];
  facadeWidth: number;
}

export type ApprovedBridgeTransition =
  | {
      readonly ok: true;
      readonly outerCarriageway: number;
      readonly innerCarriageway: number;
      readonly requiredApproach: number;
      readonly widthsFromOpening: readonly number[];
      readonly source: string;
    }
  | {
      readonly ok: false;
      readonly code: 'half_block_shift' | 'short_approach' | 'missing_approved_slice';
      readonly outerCarriageway: number;
      readonly innerCarriageway: number;
      readonly requiredApproach?: number;
      readonly availableApproach?: number;
      readonly reason: string;
      readonly source: string;
    };

export interface BridgeSpec {
  assetId: string;
  deckMin: Vec3;
  deckMax: Vec3;
  waterY: number;
  minAirBelow: number;
  leftSidewalk: number;
  rightSidewalk: number;
  outerCarriageway: number;
  innerCarriageway: number;
  approachLength: number;
  /** Approved transition slice injected from the road/bridge contract (no duplicated taper formula). */
  approvedTransition?: ApprovedBridgeTransition;
  lockedLampPos: Vec3;
  lockedLampStyle: string;
  towerPosts: readonly Vec3[];
}

export interface DistrictSnapshot {
  version: string;
  seed: string;
  generation: number;
  cells: Record<string, WorldCell>;
  plotAnchors: Record<string, Vec3>;
  vegetationIds: readonly string[];
}

export interface DistrictGraphInput {
  graphVersion: string;
  ruleVersion: string;
  seed: string;
  generation: number;
  cancelled?: boolean;
  allowedWriteBounds: Bounds3;
  roadOffsetX: number;
  ridgeOffsetX: number;
  pavingMaterial: string;
  pavingColor: string;
  bridge: BridgeSpec;
  plots: readonly [PlotSpec, PlotSpec];
  sharedEntranceCoords: readonly XZ[];
  manualPorchCells: readonly Vec3[];
  manualTreeCells: readonly Vec3[];
  baseline?: DistrictSnapshot;
}

export interface NodeTrace {
  nodeId: DistrictNodeId;
  label: string;
  dependencies: readonly DistrictNodeId[];
  readSet: readonly Vec3[];
  changedCells: readonly Vec3[];
  allowedWriteBounds: Bounds3;
  candidates: readonly string[];
  rejectedCandidates: readonly string[];
  conflicts: readonly DistrictConflict[];
  cacheHit: boolean;
  recomputed: boolean;
}

export interface RunOptions {
  mode?: ExecutionMode;
  partitionOrder?: readonly string[];
  previousCache?: Record<DistrictNodeId, string>;
}

export interface DistrictRunResult {
  ok: boolean;
  mode: ExecutionMode;
  generation: number;
  cancelled: boolean;
  recordHistory: boolean;
  rolledBack: boolean;
  bridgeTransitionWidths: readonly number[];
  cells: Record<string, WorldCell>;
  ownership: Record<string, OwnerKind>;
  instanceIds: readonly string[];
  plotAnchors: Record<string, Vec3>;
  vegetationIds: readonly string[];
  nodeTraces: readonly NodeTrace[];
  backtracks: readonly BacktrackRecord[];
  conflicts: readonly DistrictConflict[];
  cacheHashes: Record<DistrictNodeId, string>;
  snapshot: DistrictSnapshot;
}

export interface DistrictDiffResult {
  identical: boolean;
  blockDiffs: readonly string[];
  ownershipDiffs: readonly string[];
  instanceDiffs: readonly string[];
  conflictDiffs: readonly string[];
  anchorDiffs: readonly string[];
}

export interface PreviewResolution {
  accepted: boolean;
  reason?: 'stale_generation' | 'cancelled';
  activeGeneration: number;
  result: DistrictRunResult;
}
