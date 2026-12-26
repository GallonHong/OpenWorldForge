import { invoke } from '@tauri-apps/api/core';
import type { Selection } from '../voxels';
import type {
  TerrainFactCell,
  TerrainFactSnapshot,
  ScoredCandidate,
  SuitabilityCandidateInput,
  SuitabilityWeights,
  SuitabilityEvaluationResult,
} from './types';
export type SuitabilityCell = TerrainFactCell & {
  distanceToWater?: number | null;
  relief?: number | null;
  cost?: number | null;
};
export type ReportCandidate = Omit<ScoredCandidate, 'excludeCode'> & {
  excludeCode?:
    | NonNullable<ScoredCandidate['excludeCode']>
    | 'unknown_column'
    | 'outside_range'
    | 'water'
    | 'earthwork_limit';
};
export interface SuitabilityReport {
  facts: Omit<TerrainFactSnapshot, 'cells'> & { cells: readonly SuitabilityCell[] };
  result: Omit<SuitabilityEvaluationResult, 'ranked' | 'excluded'> & {
    ranked: readonly ReportCandidate[];
    excluded: readonly ReportCandidate[];
  };
  candidates: readonly SuitabilityCandidateInput[];
  seed: number;
  source?: string;
}

export type SuitabilityRequest = {
  token: number;
  revision: number;
  scope: Selection | null;
  weights: SuitabilityWeights;
  sample: boolean;
};
export async function querySuitability(request: SuitabilityRequest) {
  const report = await invoke<SuitabilityReport>('suitability_report', request);
  const facts = report?.facts,
    result = report?.result;
  if (
    facts?.readOnly !== true ||
    result?.readOnly !== true ||
    facts.coordinateSpace !== 'world_xz' ||
    !Array.isArray(facts.cells) ||
    !facts.validRange?.min ||
    !facts.validRange.max ||
    !Array.isArray(report.candidates) ||
    !Array.isArray(result.ranked) ||
    !Array.isArray(result.excluded) ||
    result.weights?.distanceWeight !== request.weights.distanceWeight ||
    result.weights.earthworkWeight !== request.weights.earthworkWeight
  ) {
    throw Error('地形报告缺失或与本次选址参数不一致');
  }
  return report;
}
