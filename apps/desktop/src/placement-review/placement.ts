export type {
  PlacementSettings,
  PlacementOption,
  PlacementReport,
} from '../../../../packages/client/src/placement-review';
import type { Selection } from '@owf/client';
import type {
  PlacementSettings,
  PlacementReport,
  Point3,
} from '../../../../packages/client/src/placement-review';
import { SUITABILITY_PRESETS } from '../../../../packages/client/src/suitability';

export type PlacementAsset = { assetId: number; version: number; name: string; size: Point3 };
export interface PlacementReviewWorkbenchProps {
  assets: readonly PlacementAsset[];
  settings: PlacementSettings;
  onChange: (next: PlacementSettings) => void;
  scope: Selection | null;
  scopeLabel: string;
  existingRoads?: number;
  suggestedRoad?: Point3;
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
