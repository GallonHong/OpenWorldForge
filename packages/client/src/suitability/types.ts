// P1-26 types for terrain facts, suitability heatmap, rule weights, and deterministic candidate scoring.
export type Point2 = readonly [number, number];
export type Point3 = readonly [number, number, number];

export interface TerrainFactCell {
  readonly x: number;
  readonly z: number;
  /** null means unknown / unloaded column — NEVER substitute 0. */
  readonly groundY: number | null;
  readonly waterY: number | null;
  readonly slope: number | null;
  readonly protectedConflict: boolean;
}

export interface TerrainFactSnapshot {
  readonly snapshotVersion: number;
  readonly coordinateSpace: 'world_xz';
  readonly units: {
    readonly distance: 'blocks';
    readonly earthwork: 'blocks';
    readonly slope: 'blocks/block';
  };
  readonly validRange: { readonly min: Point2; readonly max: Point2 };
  readonly readOnly: true;
  readonly cells: readonly TerrainFactCell[];
}

export interface SuitabilityWeights {
  readonly id: 'warehouse' | 'residence' | 'custom';
  readonly label: string;
  readonly distanceWeight: number; // wD
  readonly earthworkWeight: number; // wF
}

export interface SuitabilityCandidateInput {
  readonly id: string;
  readonly label: string;
  readonly anchor: Point3;
  readonly distanceToRoad: number; // D (blocks)
  readonly earthworkCells: number; // F (blocks)
  readonly protectedConflicts: readonly Point3[];
}

export interface ScoredCandidate {
  readonly id: string;
  readonly label: string;
  readonly anchor: Point3;
  readonly eligible: boolean;
  readonly distanceCost: number;
  readonly earthworkCost: number;
  readonly totalScore: number | null; // lower is better; null if excluded
  readonly excludeCode?: 'protected_conflict' | 'invalid_spatial_fact';
  readonly excludeReason?: string;
  readonly conflictCoords: readonly Point3[];
}

export interface SuitabilityEvaluationResult {
  readonly ok: boolean;
  readonly readOnly: true;
  readonly error?: string;
  readonly ranked: readonly ScoredCandidate[];
  readonly excluded: readonly ScoredCandidate[];
  readonly winnerId: string | null;
  readonly weights: SuitabilityWeights;
}
