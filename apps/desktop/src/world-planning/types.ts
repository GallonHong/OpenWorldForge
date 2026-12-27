import type { PlanDocument, PlanPreview, AssetLibraryStore } from '@owf/client';
export {
  riverValleyExample,
  type GridPoint,
  type PlanDocument,
  type PlanKind,
  type PlanRegion,
  type PlanColumn,
  type PlanPreview,
} from '@owf/client';
export interface WorldPlannerProps {
  initial: PlanDocument;
  startMcp?: boolean;
  library?: AssetLibraryStore;
  onPreview: (doc: PlanDocument) => Promise<PlanPreview>;
  onSave: (doc: PlanDocument) => void;
  onDirty: (dirty: boolean) => void;
  onOpen3D: (doc: PlanDocument, preview: PlanPreview) => Promise<void>;
  onClose: () => void;
}
