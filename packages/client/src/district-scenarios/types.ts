// P1-20 types for Riverbend cross-partition reconciliation, canonical page ordering,
// S07 equivalence verification, and S08 dual-replica export & provenance checklist.

export type Vec3 = readonly [number, number, number];
export type PageCoord = readonly [number, number, number];
export type DistrictPreset = 'victorian_harbor' | 'modern';
export type EvaluationOrder = 'forward' | 'reverse' | 'whole';
export type TriggerSource = 'manual_ui' | 'procedural_node' | 'mcp_request';

export interface DistrictCellRecord {
  readonly coord: Vec3;
  readonly state: string;
  readonly owner: string;
  readonly protectedKind?: 'tree' | 'inventory' | 'hand_edit_window' | 'locked_lamp';
}

export interface DistrictCandidateWrite {
  readonly coord: Vec3;
  readonly instanceId: string;
  readonly partId: string;
  readonly blockState: string;
  readonly sourcePartition: string;
}

export interface PartitionBatch {
  readonly partitionId: string;
  readonly writes: readonly DistrictCandidateWrite[];
}

export interface ReconcileConflict {
  readonly coord: Vec3;
  readonly kind:
    | 'state_mismatch'
    | 'owner_conflict'
    | 'protected_zone'
    | 'inventory_protected'
    | 'hand_edit_protected'
    | 'stale_revision'
    | 'budget_exceeded';
  readonly message: string;
}

export interface PageDiffSummary {
  readonly page: PageCoord;
  readonly pageKey: string;
  readonly changedCount: number;
  readonly deduplicatedCount: number;
}

export interface DistrictRevisions {
  readonly projectRevision: number;
  readonly dependencyRevision: number;
}

export interface DistrictPreview {
  readonly previewId: number;
  readonly label: string;
  readonly trigger: TriggerSource;
  readonly order: EvaluationOrder;
  readonly preset: DistrictPreset;
  readonly revisions: DistrictRevisions;
  readonly canonicalPageOrder: readonly PageCoord[];
  readonly pageDiffs: readonly PageDiffSummary[];
  readonly writes: readonly DistrictCandidateWrite[];
  readonly deduplicatedCount: number;
  readonly conflicts: readonly ReconcileConflict[];
  readonly canonicalDigest: string;
  readonly ok: boolean;
  readonly confirmed: boolean;
}

export interface ProvenanceEntry {
  readonly id: string;
  readonly role: string;
  readonly source: string;
  readonly license: string;
  readonly notes: string;
}

export interface ClientCheckItem {
  readonly id: string;
  readonly platform: 'java' | 'bedrock';
  readonly check: string;
  readonly status: 'unverified_requires_client';
  readonly notes: string;
}

export interface DualReplicaExportResult {
  readonly beforeSchem: Uint8Array;
  readonly afterSchem: Uint8Array;
  readonly beforeSize: { readonly width: number; readonly height: number; readonly length: number };
  readonly afterSize: { readonly width: number; readonly height: number; readonly length: number };
  readonly roundtripVerified: boolean;
  readonly changedCellCount: number;
  readonly sourceWorldUntouched: boolean;
  readonly provenance: readonly ProvenanceEntry[];
  readonly clientChecklist: readonly ClientCheckItem[];
}
