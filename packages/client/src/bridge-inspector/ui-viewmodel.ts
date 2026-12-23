// Offline presentation view-model for P1-19 bridge inspector panels.
import type { ProfileInspectionResult, SnapEvaluationResult } from './types';

export function formatSnapBadge(result: SnapEvaluationResult): string {
  if (result.ok) return '吸附校验通过（仅候选）';
  return `已拒绝（零写入）· ${result.issues.length} 项冲突`;
}

export function summarizeDiagnostics(result: ProfileInspectionResult): {
  errors: number;
  warnings: number;
  unknowns: number;
  repairs: number;
} {
  return {
    errors: result.diagnostics.filter((d) => d.severity === 'error').length,
    warnings: result.diagnostics.filter((d) => d.severity === 'warning').length,
    unknowns: result.diagnostics.filter((d) => d.evidenceStatus === 'unknown').length,
    repairs: result.repairCandidates.length,
  };
}
