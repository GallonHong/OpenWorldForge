import type {
  BacktrackRecord,
  Bounds3,
  DistrictDiffResult,
  DistrictNodeId,
  DistrictRunResult,
  ExecutionMode,
  Vec3,
} from '../../../../packages/client/src/district-graph';

export interface DistrictSettings {
  roadShift: boolean;
  ridgeShift: boolean;
  pavingOnly: boolean;
  shortApproach: boolean;
  locked: boolean;
  facadeWidth: 29 | 30;
  roadWidth: 13 | 11;
  mode: ExecutionMode;
}
export const DEFAULT_DISTRICT_SETTINGS: DistrictSettings = {
  roadShift: false,
  ridgeShift: false,
  pavingOnly: false,
  shortApproach: false,
  locked: false,
  facadeWidth: 29,
  roadWidth: 13,
  mode: 'whole',
};

export interface DistrictNode {
  nodeId: string;
  label: string;
  dependencies: readonly string[];
  readCount: number;
  changeCount: number;
  cacheHit: boolean;
  recomputed?: boolean;
  inputs?: readonly string[];
  outputs?: readonly string[];
  bounds?: Bounds3;
  candidates?: readonly string[];
  rejectedCandidates?: readonly string[];
}
export interface DistrictIssue {
  code: string;
  nodeId: string;
  message: string;
  coords?: readonly Vec3[];
  segment?: string;
  suggestion?: string;
  path?: readonly string[];
}
export interface DistrictChange {
  at: Vec3;
  base: string;
  current: string;
  next: string;
  owner: string;
  action: string;
  node?: string;
}
export interface DistrictGraphReport {
  ok: boolean;
  generation: number;
  nodes: readonly DistrictNode[];
  conflicts: readonly DistrictIssue[];
  backtracks: readonly BacktrackRecord[];
  bridgeTransitionWidths: readonly number[];
  restored: number;
  changed: number;
  diff?: DistrictDiffResult;
  canPreview?: boolean;
  snapshotDigest?: string;
  changes?: readonly DistrictChange[];
}
export interface DistrictRuntimeProps {
  settings: DistrictSettings;
  report: DistrictGraphReport | null;
  onChange: (v: DistrictSettings) => void;
  onRun: () => void;
  onPreview: () => void;
  onCancel: () => void;
  busy: boolean;
  error?: string;
  staleBanner?: string | null;
}

// Keep the original Gemini inspector contract for read-only comparison snapshots.
export interface DistrictTraceProps {
  run: DistrictRunResult;
  diff?: DistrictDiffResult;
  selectedNodeId: DistrictNodeId | null;
  executionMode: ExecutionMode;
  staleBanner?: string | null;
  onSelectNode: (nodeId: DistrictNodeId) => void;
  onChangeMode: (mode: ExecutionMode) => void;
  onToggleRoadShift: () => void;
  onToggleRidgeShift: () => void;
  onTogglePavingOnly: () => void;
  onCommit: () => void;
  onRollback: () => void;
  onCancel: () => void;
}

export type DistrictTraceReport = Omit<DistrictGraphReport, 'changed' | 'restored'>;
export function traceReport({ run, diff }: DistrictTraceProps): DistrictTraceReport {
  return {
    ok: run.ok && !run.cancelled,
    generation: run.generation,
    nodes: run.nodeTraces.map((n) => ({
      nodeId: n.nodeId,
      label: n.label,
      dependencies: n.dependencies,
      readCount: n.readSet.length,
      changeCount: n.changedCells.length,
      bounds: n.allowedWriteBounds,
      candidates: n.candidates,
      rejectedCandidates: n.rejectedCandidates,
      cacheHit: n.cacheHit,
      recomputed: n.recomputed,
      inputs: n.readSet.map((p) => '[' + p.join(', ') + ']'),
      outputs: n.changedCells.map((p) => '[' + p.join(', ') + ']'),
    })),
    bridgeTransitionWidths: run.bridgeTransitionWidths,
    backtracks: run.backtracks,
    conflicts: run.conflicts,
    diff,
  };
}
