import type { XYZ } from './voxels';
import type { RoadSpec } from './road-profile';
import {
  canonicalWritesDigest,
  compareVec3,
  comparePages,
  pageOf,
} from './district-scenarios/reconcile';
import type {
  DistrictPreset,
  EvaluationOrder,
  TriggerSource,
  DistrictPreview,
} from './district-scenarios/types';
export interface DistrictRequest {
  project: number;
  dependencies: number;
  preset: DistrictPreset;
  order: EvaluationOrder;
  trigger: TriggerSource;
  budget: number;
  road?: RoadSpec;
}
export interface DistrictReport extends Omit<DistrictRequest, 'budget' | 'road'> {
  riverbend: boolean;
  bounds: [XYZ, XYZ];
  duplicates: number;
  pages: { page: XYZ; changed: number; duplicates: number }[];
  writes: { at: XYZ; owner: string; part: string; block: string }[];
}
export function validDistrict(r: DistrictReport) {
  const point = (p: XYZ) => Array.isArray(p) && p.length === 3 && p.every(Number.isSafeInteger);
  return (
    !!r &&
    Array.isArray(r.writes) &&
    r.writes.length > 0 &&
    r.writes.length <= 8192 &&
    r.writes.every(
      (c) =>
        c &&
        point(c.at) &&
        typeof c.block === 'string' &&
        typeof c.part === 'string' &&
        typeof c.owner === 'string',
    ) &&
    Array.isArray(r.pages) &&
    r.pages.length > 0 &&
    r.pages.every(
      (p) =>
        p && point(p.page) && Number.isSafeInteger(p.changed) && Number.isSafeInteger(p.duplicates),
    ) &&
    r.pages.reduce((n, p) => n + p.changed, 0) === r.writes.length &&
    r.pages.reduce((n, p) => n + p.duplicates, 0) === r.duplicates
  );
}
export function districtView(r: DistrictReport, token: number): DistrictPreview {
  const writes = r.writes.map((c) => ({
    coord: c.at,
    instanceId: c.owner,
    partId: c.part,
    blockState: c.block,
    sourcePartition: 'approved',
  }));
  // Only the legacy comparison digest is XYZ-ordered inside pages. Do not
  // reorder the Rust stream used for history and viewport invalidation.
  const comparison = [...writes].sort(
    (a, b) => comparePages(pageOf(a.coord), pageOf(b.coord)) || compareVec3(a.coord, b.coord),
  );
  return {
    previewId: token,
    label: r.riverbend ? '河湾镇' : '当前道路',
    trigger: r.trigger,
    order: r.order,
    preset: r.preset,
    revisions: { projectRevision: r.project, dependencyRevision: r.dependencies },
    canonicalPageOrder: r.pages.map((p) => p.page),
    pageDiffs: r.pages.map((p) => ({
      page: p.page,
      pageKey: p.page.join(','),
      changedCount: p.changed,
      deduplicatedCount: p.duplicates,
    })),
    writes,
    deduplicatedCount: r.duplicates,
    conflicts: [],
    canonicalDigest: canonicalWritesDigest(comparison),
    ok: true,
    confirmed: false,
  };
}
