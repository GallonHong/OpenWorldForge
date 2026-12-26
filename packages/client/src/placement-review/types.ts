// P1-27 types for warehouse smart placement, entrance annotations, alternatives, and undoable review.
export type Point2 = readonly [number, number];
export type Point3 = readonly [number, number, number];
export type RotationDeg = 0 | 90 | 180 | 270;

export interface WarehouseAssetMaster {
  readonly id: string;
  readonly version: number;
  readonly footprint: readonly [number, number]; // [widthX, lengthZ]
  readonly entrances: readonly Point2[]; // relative to [0, 0]
}

export interface PlacementContext {
  readonly baseRevision: number;
  readonly expectedRevision: number;
  readonly searchBudget: number;
  readonly roadAnchors: readonly Point2[];
  readonly blockedCells: readonly Point2[];
  readonly manualPorchCells: readonly Point3[];
  readonly waterCells: readonly Point2[];
  readonly foundationMinY: number;
}

export interface PlacementCandidate {
  readonly id: string;
  readonly anchor: Point3;
  readonly rotation: RotationDeg;
  readonly mirrored: boolean;
  readonly roadPath: readonly Point2[];
  readonly earthworkWrites: readonly Point3[];
  readonly reason: string;
  readonly score: number;
}

export type PlacementFailureCode =
  'missing_entrance_marker' | 'all_entrances_blocked' | 'stale_request' | 'search_budget_exceeded';

export interface PlacementPlanResult {
  readonly ok: boolean;
  readonly zeroWrite: boolean;
  readonly code?: PlacementFailureCode;
  readonly alternatives: readonly PlacementCandidate[];
  readonly blockedCoords: readonly Point2[];
  readonly checkedNodes: number;
  readonly searchExhausted: boolean;
  readonly message: string;
}
