import { invoke } from '@tauri-apps/api/core';
import type { Selection } from '../voxels';
import type { SuitabilityWeights } from '../suitability/types';
import type { PlacementCandidate, Point2, Point3 } from './types';

export type PlacementSettings = {
  assetId: number;
  version: number;
  entrance: Point3 | null;
  out: Point2;
  road: Point3 | null;
  searchBudget: number;
  weights: SuitabilityWeights;
};
export type PlacementOption = Pick<PlacementCandidate, 'id' | 'anchor' | 'mirrored' | 'score'> & {
  rotation: number;
  entrances: readonly Point3[];
  path: readonly Point3[];
  cut: number;
  fill: number;
  pave: number;
  reads: number;
  writes: number;
  reason?: string;
};
export interface PlacementReport {
  alternatives: readonly PlacementOption[];
  rejected: readonly {
    code: string;
    at?: Point3 | null;
    id: string;
    checkedNodes: number;
    message?: string;
  }[];
  checkedNodes: number;
  message?: string;
}

export type PlacementRequest = {
  token: number;
  revision: number;
  scope: Selection;
  settings: PlacementSettings;
};
export type PlacementPreviewAction = Omit<PlacementRequest, 'token'> & {
  action: 'placement_preview';
  candidateId: string;
};

export async function queryPlacement(request: PlacementRequest) {
  const plan = await invoke<PlacementReport>('placement_report', request);
  if (
    !Array.isArray(plan?.alternatives) ||
    !Array.isArray(plan.rejected) ||
    !Number.isSafeInteger(plan.checkedNodes)
  )
    throw Error('仓库方案报告无效');
  const ids = new Set<string>();
  for (const choice of plan.alternatives) {
    if (
      typeof choice.id !== 'string' ||
      !choice.id ||
      ids.has(choice.id) ||
      !Array.isArray(choice.path) ||
      !choice.path.length ||
      !Array.isArray(choice.entrances) ||
      !choice.entrances.length ||
      ![choice.anchor, ...choice.entrances, ...choice.path].every(
        (p) => Array.isArray(p) && p.length === 3 && p.every(Number.isSafeInteger),
      )
    )
      throw Error('仓库方案缺少唯一标识、入口或接路坐标');
    ids.add(choice.id);
  }
  return plan;
}

export function placementPreview(
  request: PlacementRequest,
  report: PlacementReport,
  id: string,
): PlacementPreviewAction {
  if (!report.alternatives.some((option) => option.id === id))
    throw Error('方案已失效，请重新计算');
  const { revision, scope, settings } = request;
  return { action: 'placement_preview', revision, scope, settings, candidateId: id };
}

// A proposal only. The caller must opt in and must never replace a hand selection.
export function centerScope(bounds: Selection, planeY?: number): Selection | null {
  const [x, y, z] = bounds.min;
  const width = bounds.max[0] - x + 1,
    height = bounds.max[1] - y + 1,
    depth = bounds.max[2] - z + 1;
  if (width * height * depth <= 65_536 || width < 32 || height < 16 || depth < 32) return null;
  const left = x + Math.floor((width - 32) / 2);
  const north = z + Math.floor((depth - 32) / 2);
  const base =
    planeY == null
      ? y + Math.floor((height - 16) / 2)
      : Math.max(y, Math.min(bounds.max[1] - 15, planeY - 4));
  return { min: [left, base, north], max: [left + 31, base + 15, north + 31] };
}
