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
export type StreetStyle = 'oldTown' | 'hillside' | 'waterfront' | 'grid';
export type StoreKind = 'tavern' | 'fishMarket' | 'lookout' | 'bakery';
export type StreetPoint = [number, number];
export interface StreetZone {
  layout: 'block' | 'market';
  outline: StreetPoint[];
}
export interface ShopRef {
  assetId: string;
  version: number;
  digest: string;
  door: XYZ;
  toward: StreetPoint;
}
export interface ShopTemplate {
  source: ShopRef;
  palette: string[];
  blocks: [number, number, number, number][];
}
export interface StreetRequest {
  bridge?: boolean;
  entrances?: boolean;
  zone?: StreetZone;
  refit?: boolean;
  preserveTrees?: boolean;
  lampSpacing?: number;
  id?: number;
  style: StreetStyle;
  path: StreetPoint[];
  width: 1 | 3 | 5;
  locked: number[];
  shops: StoreKind[];
  templates?: (ShopTemplate | null)[];
}
export interface StreetShop {
  group: number;
  kind: StoreKind;
  door: XYZ;
  previous?: XYZ;
  toward: StreetPoint;
  locked: boolean;
  edited?: boolean;
  source?: ShopRef;
}
export interface StreetReport {
  span?: { water: number; deck: number; clearance: 2; wetCells: number };
  entrances?: boolean;
  access?: { group: number; at: XYZ; rise: number; stair: boolean; note: string }[];
  joint?: { terrainWrites: number; regraded: number; rerouted: number };
  zone?: StreetZone;
  preserveTrees?: boolean;
  enclosed?: number;
  nodes?: import('./district-graph').DistrictNode[];
  dryMarket?: boolean;
  lampSpacing?: number;
  cut?: number;
  fill?: number;
  id: number;
  clearedTrees: number;
  connectors: number;
  style: StreetStyle;
  path: XYZ[];
  anchors: StreetPoint[];
  width: 1 | 3 | 5;
  shops: StreetShop[];
}
export interface DistrictRequest {
  project: number;
  dependencies: number;
  preset: DistrictPreset;
  order: EvaluationOrder;
  trigger: TriggerSource;
  budget: number;
  road?: RoadSpec;
  street?: StreetRequest;
}
export interface DistrictReport extends Omit<DistrictRequest, 'budget' | 'road' | 'street'> {
  street?: StreetReport;
  riverbend: boolean;
  bounds: [XYZ, XYZ];
  duplicates: number;
  pages: { page: XYZ; changed: number; duplicates: number }[];
  writes: { at: XYZ; owner: string; part: string; block: string }[];
}
export function validDistrict(r: DistrictReport) {
  const point = (p: XYZ) => Array.isArray(p) && p.length === 3 && p.every(Number.isSafeInteger);
  const xz = (p: StreetPoint) =>
    Array.isArray(p) && p.length === 2 && p.every(Number.isSafeInteger);
  const s = r?.street;
  if (
    s !== undefined &&
    (!s ||
      !Number.isSafeInteger(s.id) ||
      s.id < 1 ||
      s.id > 256 ||
      ![1, 3, 5].includes(s.width) ||
      !['oldTown', 'hillside', 'waterfront', 'grid'].includes(s.style) ||
      !Array.isArray(s.path) ||
      s.path.length < 2 ||
      s.path.length > 2048 ||
      !s.path.every(point) ||
      !Array.isArray(s.anchors) ||
      s.anchors.length < 2 ||
      s.anchors.length > 16 ||
      !s.anchors.every(xz) ||
      (s.zone !== undefined &&
        (!s.zone ||
          !['block', 'market'].includes(s.zone.layout) ||
          !Array.isArray(s.zone.outline) ||
          s.zone.outline.length < 3 ||
          s.zone.outline.length > 256 ||
          !s.zone.outline.every(xz))) ||
      (s.preserveTrees !== undefined && typeof s.preserveTrees !== 'boolean') ||
      (s.span !== undefined &&
        (!s.span ||
          !Number.isSafeInteger(s.span.deck) ||
          !Number.isSafeInteger(s.span.water) ||
          s.span.deck !== s.span.water + 3 ||
          s.span.clearance !== 2 ||
          !Number.isSafeInteger(s.span.wetCells) ||
          s.span.wetCells < 1 ||
          s.span.wetCells > 8192)) ||
      (s.entrances !== undefined && typeof s.entrances !== 'boolean') ||
      (s.access !== undefined &&
        (!Array.isArray(s.access) ||
          s.access.length > 4 ||
          !s.access.every(
            (a) =>
              a &&
              Number.isSafeInteger(a.group) &&
              point(a.at) &&
              [-1, 0, 1].includes(a.rise) &&
              typeof a.stair === 'boolean' &&
              typeof a.note === 'string' &&
              a.note.length <= 128,
          ))) ||
      (s.joint !== undefined &&
        (!s.joint ||
          ![s.joint.terrainWrites, s.joint.regraded, s.joint.rerouted].every(
            (n) => Number.isSafeInteger(n) && n >= 0 && n <= 8192,
          ))) ||
      (s.nodes !== undefined &&
        (!Array.isArray(s.nodes) ||
          s.nodes.length !== 6 ||
          !s.nodes.every(
            (n) =>
              n &&
              typeof n.nodeId === 'string' &&
              typeof n.label === 'string' &&
              Array.isArray(n.dependencies) &&
              n.dependencies.length <= 6 &&
              n.dependencies.every((d) => typeof d === 'string') &&
              Number.isSafeInteger(n.readCount) &&
              n.readCount >= 0 &&
              Number.isSafeInteger(n.changeCount) &&
              n.changeCount >= 0 &&
              n.changeCount <= 8192,
          ))) ||
      !Array.isArray(s.shops) ||
      s.shops.length > 4 ||
      !s.shops.every(
        (a, i) =>
          a &&
          a.group === 257 + (s.id - 1) * 4 + i &&
          ['tavern', 'fishMarket', 'lookout', 'bakery'].includes(a.kind) &&
          point(a.door) &&
          xz(a.toward) &&
          typeof a.locked === 'boolean' &&
          (a.previous === undefined || point(a.previous)),
      ))
  )
    return false;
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
