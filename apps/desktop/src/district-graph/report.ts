import type {
  DistrictGraphReport,
  DistrictSettings,
  DistrictDiffResult,
  DistrictNodeId,
  DistrictRunResult,
  ExecutionMode,
} from '../../../../packages/client/src/district-graph';

export { DEFAULT_DISTRICT_SETTINGS } from '../../../../packages/client/src/district-graph';
export type {
  DistrictSettings,
  DistrictNode,
  DistrictIssue,
  DistrictChange,
  DistrictGraphReport,
} from '../../../../packages/client/src/district-graph';

export interface DistrictRuntimeProps {
  settings: DistrictSettings;
  report: DistrictGraphReport | null;
  onChange: (v: DistrictSettings) => void;
  onRun: () => void;
  onPreview: () => void;
  onCancel: () => void;
  busy: boolean;
  running?: boolean;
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
