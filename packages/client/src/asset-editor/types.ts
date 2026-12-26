import type { SceneBlock, ScenePart } from '../archivox/scene';
import type { LibraryVersionRef } from '../library/types';
import type { XYZ } from '../voxels';

export const ASSET_EDITOR_SCHEMA = 1;

export type PartRole =
  'road' | 'roof' | 'lamp' | 'protected' | 'tower' | 'pier' | 'walkway' | 'other';

export type ValueSourceKind =
  'inherited' | 'instance_override' | 'locked' | 'manual_edit' | 'world_road';

export type ConfidenceLevel = 'manual' | 'high' | 'low';

/**
 * Reuses Archivox `ScenePart` geometry (`id`, `name`, `min`, `max`, `parent`, `boxes`, `cells`)
 * and adds smart-asset annotation metadata without duplicating coordinate structures.
 */
export interface SmartPartAnnotation extends ScenePart {
  role: PartRole;
  confidence: ConfidenceLevel;
  confirmed: boolean;
  mutable: boolean;
  protectedVolume?: boolean;
  materialSlot?: string;
  tags?: string[];
}

export interface PartTreeNode {
  part: SmartPartAnnotation;
  depth: number;
  children: PartTreeNode[];
}

export interface SmartProvenance {
  kind: 'synthetic_fixture' | 'local_structure' | 'tower_bridge_reference';
  sourceLabel: string;
  upstreamRepo?: string;
  upstreamCommit?: string;
  license?: string;
  osmWayId?: number;
  wikidata?: string;
  threeDmrId?: number;
  verifiedRealWorld: boolean;
  notes: string[];
}

export interface SmartMasterVersion {
  schema: 1;
  assetId: string;
  version: number;
  name: string;
  size: XYZ;
  originOffset: XYZ;
  parts: SmartPartAnnotation[];
  blocks: SceneBlock[];
  sourceRef?: LibraryVersionRef;
  sourceDigest?: string;
  provenance: SmartProvenance;
  createdAt: number;
}

export interface InstanceTransform {
  origin: XYZ;
  rotation: 0 | 90 | 180 | 270;
  mirror: 'none' | 'x' | 'z';
}

export interface PartLockState {
  locked: boolean;
  reason?: string;
}

export interface PartOverrideState {
  partId: string;
  value: string;
  source: ValueSourceKind;
  label: string;
}

export interface ManualCellEdit {
  local: XYZ;
  world: XYZ;
  partId?: string;
  previousBlock: string;
  currentBlock: string;
}

export interface OwnedInstanceCell {
  local: XYZ;
  world: XYZ;
  partId: string;
  block: string;
}

export interface SmartInstance {
  instanceId: string;
  name: string;
  assetId: string;
  version: number;
  transform: InstanceTransform;
  partLocks: Record<string, PartLockState>;
  overrides: Record<string, PartOverrideState>;
  manualCells: ManualCellEdit[];
  ownedCells: OwnedInstanceCell[];
  lastConfirmedSnapshot: SceneBlock[];
  libraryRecordRemoved?: boolean;
}

export interface PreservedCoord {
  instanceId: string;
  partId: string;
  local: XYZ;
  world: XYZ;
  reason: 'locked' | 'manual_edit' | 'protected_volume' | 'unconfirmed_low_confidence';
}

export interface ConflictCoord {
  instanceId: string;
  partId: string;
  local?: XYZ;
  world?: XYZ;
  reason: 'missing_part_id' | 'manual_conflict' | 'locked_conflict' | 'protected_volume';
  detail: string;
}

export interface CandidateBlock {
  instanceId: string;
  partId: string;
  local: XYZ;
  world: XYZ;
  oldBlock: string;
  newBlock: string;
}

export interface PartDiffItem {
  partId: string;
  partName: string;
  role: PartRole;
  status:
    | 'unchanged'
    | 'updated'
    | 'locked_preserved'
    | 'manual_preserved'
    | 'protected_preserved'
    | 'missing_in_target'
    | 'added_in_target'
    | 'unconfirmed_skipped';
  oldBlocksCount: number;
  newBlocksCount: number;
  changedCells: number;
}

export interface UpgradePreview {
  schema: 1;
  assetId: string;
  fromVersion: number;
  toVersion: number;
  targetInstanceIds: string[];
  affectedInstances: string[];
  skippedInstances: Array<{ instanceId: string; reason: string }>;
  preservedCoords: PreservedCoord[];
  conflictCoords: ConflictCoord[];
  candidateBlocks: CandidateBlock[];
  partDiffs: PartDiffItem[];
  canApply: boolean;
}

export interface AssetEditorSnapshot {
  schema: 1;
  masters: SmartMasterVersion[];
  instances: SmartInstance[];
  selectedInstanceId?: string;
  selectedPartId?: string;
}

export type DuplicateNamePolicy = 'keep_distinct' | 'create_version' | 'overwrite_with_confirm';
