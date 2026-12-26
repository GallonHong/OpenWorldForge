import type { Selection } from '@owf/client';
import type {
  PlacementCandidate,
  Point2,
  Point3,
} from '../../../../packages/client/src/placement-review';
import {
  SUITABILITY_PRESETS,
  type SuitabilityWeights,
} from '../../../../packages/client/src/suitability';

export type PlacementAsset = { assetId: number; version: number; name: string; size: Point3 };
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
export interface PlacementReviewWorkbenchProps {
  assets: readonly PlacementAsset[];
  settings: PlacementSettings;
  onChange: (next: PlacementSettings) => void;
  scope: Selection | null;
  scopeLabel: string;
  existingRoads?: number;
  plan: PlacementReport | null;
  onPlan: () => void;
  onPreview: (id: string) => void;
  onClear: () => void;
  onImport?: () => void;
  onExample?: () => void;
  busy: boolean;
  error?: string;
}

export function defaultPlacementSettings(
  asset?: PlacementAsset,
  entrance: Point3 | null = null,
  road: Point3 | null = null,
): PlacementSettings {
  return {
    assetId: asset?.assetId ?? -1,
    version: asset?.version ?? 0,
    entrance,
    out: [0, -1],
    road,
    searchBudget: 25_600,
    weights: SUITABILITY_PRESETS.warehouse,
  };
}
