// P1-19 types for dual-end bridge socket annotation, snapping, clearance,
// cable/suspender diagnostics, and revision-bound cancellable repair previews (S04-S06).

export type Vec3 = readonly [number, number, number];
export type BridgeEndpoint = 'north' | 'south';
export type DualEndTransitionMode = 'transition' | 'follow_north' | 'follow_south';

export interface Box3 {
  readonly min: Vec3;
  readonly max: Vec3;
}

export interface BridgeSocket {
  readonly id: BridgeEndpoint;
  readonly position: Vec3;
  readonly outwardNormal: Vec3;
  readonly landingY: number;
  readonly approachLength: number;
  readonly leftSidewalk: number;
  readonly carriageway: number;
  readonly rightSidewalk: number;
  readonly styleId: string;
}

/**
 * Strictly separates bridge deck editable surface from landward approach roadbed volume.
 * Under-bridge water columns MUST NEVER intersect `foundationApproachBoxes`.
 */
export interface EditableVolumes {
  readonly deckEditableBox: Box3;
  readonly foundationApproachBoxes: readonly Box3[];
}

export interface ReservedVolume {
  readonly id: string;
  readonly kind: 'tower' | 'pier' | 'player_lock' | 'protected' | 'unknown_column';
  readonly box: Box3;
  readonly reason: string;
}

export interface BridgeSpec {
  readonly assetId: string;
  readonly version: number;
  readonly north: BridgeSocket;
  readonly south: BridgeSocket;
  readonly waterY: number;
  readonly minAirBelow: number;
  readonly requiredApproach: number;
  readonly openingWidth: number;
  readonly minCarriageway: number;
  readonly maxElevationDelta: number;
  readonly towerLocked: boolean;
  readonly mirrored?: boolean;
  readonly volumes: EditableVolumes;
  readonly reserved: readonly ReservedVolume[];
}

export interface SnapCandidate {
  readonly id: string;
  readonly endpoint: BridgeEndpoint;
  readonly roadPosition: Vec3;
  readonly roadOutwardNormal: Vec3;
  readonly landingY: number;
  readonly groundKnown: boolean;
  readonly score: number;
}

export type SnapRejectionCode =
  | 'ok'
  | 'no_candidate'
  | 'ambiguous_candidates'
  | 'elevation_exceeded'
  | 'unknown_ground'
  | 'insufficient_approach'
  | 'insufficient_clearance'
  | 'locked_tower_conflict'
  | 'under_bridge_fill_forbidden';

export interface SnapIssue {
  readonly code: Exclude<SnapRejectionCode, 'ok'>;
  readonly endpoint: BridgeEndpoint | 'span';
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface SnapEvaluationResult {
  readonly ok: boolean;
  readonly zeroWrite: boolean;
  readonly primaryStatus: SnapRejectionCode;
  readonly chosen: Partial<Record<BridgeEndpoint, SnapCandidate>>;
  readonly transitionMode: DualEndTransitionMode;
  readonly deduplicatedLamps: number;
  readonly issues: readonly SnapIssue[];
}

export interface VoxelBlock {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly state: string;
}

export interface CableDiagnostic {
  readonly kind:
    'broken_cable' | 'hanging_suspender' | 'walkway_roof_ambiguity' | 'unknown_evidence';
  readonly coords: Vec3;
  readonly severity: 'error' | 'warning';
  readonly evidenceStatus: 'observed' | 'unknown';
  readonly message: string;
}

export interface RepairOperation {
  readonly coord: Vec3;
  readonly previous: string | null;
  readonly blockState: string;
  readonly cancellable: true;
  readonly reason: string;
}

export interface ProfileInspectionResult {
  readonly deckContinuous: boolean;
  readonly deckGaps: readonly Vec3[];
  readonly walkwayInteriorStatus: 'observed_open' | 'observed_blocked' | 'unknown';
  readonly walkwayRoofSeparateFromInterior: boolean;
  readonly waterCount: number;
  readonly minAirClearance: number | null;
  readonly unknownWaterColumns: number;
  readonly diagnostics: readonly CableDiagnostic[];
  readonly repairCandidates: readonly RepairOperation[];
  readonly skippedReserved: readonly { coord: Vec3; reason: string }[];
  readonly playerWalkability: 'unverified_requires_client';
}

export interface RevisionVector {
  readonly projectRevision: number;
  readonly assetVersion: number;
  readonly roadRevision: number;
  readonly terrainRevision: number;
}

export interface HandEditedConflict {
  readonly coord: Vec3;
  readonly owner: string;
  readonly currentState: string;
  readonly candidateState: string;
  readonly reason: string;
}

export interface BridgePreviewToken {
  readonly previewId: number;
  readonly instanceId: string;
  readonly label: string;
  readonly revisions: RevisionVector;
  readonly operations: readonly RepairOperation[];
  readonly ownedCellsToClear: readonly Vec3[];
  readonly handEditedConflicts: readonly HandEditedConflict[];
  readonly cancellable: true;
}

export interface CommitResult {
  readonly ok: boolean;
  readonly code?: 'stale_preview' | 'hand_edit_conflict' | 'no_preview';
  readonly message: string;
  readonly revisions: RevisionVector;
  readonly appliedCount: number;
  readonly clearedOwnedCount: number;
  readonly conflicts: readonly HandEditedConflict[];
}
