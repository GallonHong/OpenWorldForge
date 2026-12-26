// P1-21 types for multi-selection, additive/subtractive boxes, holes, and paged outlines.
// Pure TypeScript, zero extra dependencies.

export type Point3 = readonly [number, number, number];

export type SelectionOpMode = 'add' | 'subtract' | 'replace';

export interface Box3 {
  readonly min: Point3;
  readonly max: Point3;
}

export interface SelectionBoxOp {
  readonly id: number;
  readonly mode: SelectionOpMode;
  readonly min: Point3;
  readonly max: Point3;
  readonly nonAirOnly: boolean;
  readonly label?: string;
}

export interface PageSelectionMask {
  readonly page: Point3;
  readonly key: string;
  readonly count: number;
  readonly nonAirCount: number;
  /** Indices inside 16×16×16 page in OWF slot order: lx + 16*lz + 256*ly. */
  readonly slots: readonly number[];
}

export interface SelectionSnapshot {
  readonly totalCells: number;
  readonly nonAirCells: number;
  readonly pageCount: number;
  readonly pageMasks: readonly PageSelectionMask[];
  readonly activeBox: Box3 | null;
  readonly activeBoxId: number | null;
  readonly isDiscontinuous: boolean;
  readonly hasHoles: boolean;
  readonly isFullBox: boolean;
  readonly bounds: Box3 | null;
  readonly opCount: number;
  readonly historyDepth: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly dragActive: boolean;
  readonly pendingPreviewCells: number;
  readonly flightBlocked: boolean;
  readonly notice: string;
}

export type ToolSupportStatus = 'supported' | 'disabled_multi' | 'disabled_holes';

export interface MultiSelectionToolInfo {
  readonly id: 'fill' | 'replace' | 'clear' | 'protect' | 'array' | 'mirror';
  readonly label: string;
  readonly status: ToolSupportStatus;
  readonly reason: string;
}

export interface CommitCheckResult {
  readonly ok: boolean;
  readonly zeroWrite: boolean;
  readonly code?: 'empty_selection' | 'protected_conflict' | 'over_budget';
  readonly affectedCells: number;
  readonly conflictCoords: readonly Point3[];
  readonly message: string;
}

export interface SelectionError {
  readonly ok: false;
  readonly code: 'over_budget' | 'flight_active' | 'no_active_drag' | 'invalid_coords';
  readonly message: string;
}
