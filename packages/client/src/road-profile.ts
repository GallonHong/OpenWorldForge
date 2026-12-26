import type { XYZ } from './voxels';
import {
  MATERIAL_ROLES,
  type FieldPrecedence,
  type MaterialRole,
  type StyleLayerStack,
  type StylePresetId,
  type CrossSectionPlanResult,
  planBridgeCrossSection,
  presetRoles,
  STYLE_PRESETS,
} from './road-styles';
export interface BridgeJoin {
  water_y: number;
  mode: import('./bridge-inspector/types').DualEndTransitionMode;
  south: import('./road-styles').RoleLayerOverrides;
}
export interface RoadSpec {
  join?: BridgeJoin;
  center: XYZ;
  half_span: number;
  outer: XYZ;
  opening: number;
  approaches: [number, number];
  drift: [number, number];
  rise: [number, number];
  follow: boolean;
  mirrored: boolean;
  layers: StyleLayerStack;
  build: boolean;
}
export interface RoadReport {
  spec: RoadSpec;
  fields: Record<MaterialRole, [FieldPrecedence, string]>;
  slices: [number, number, number, number, number, number, number][];
  bounds: [XYZ, XYZ];
  changed: number;
  pages: number;
  preserved: number;
  deck_pages: number;
  deck_cells: number;
}
export function defaultRoad(center: XYZ): RoadSpec {
  const master = presetRoles('victorian_harbor');
  return {
    center,
    half_span: 8,
    outer: [2, 9, 2],
    opening: 11,
    approaches: [8, 8],
    drift: [0, 0],
    rise: [0, 0],
    follow: false,
    mirrored: false,
    build: false,
    layers: {
      master,
      road: { ...master },
      instance: { lane_marking: 'none' },
      locked: { lamp: master.lamp! },
    },
  };
}
export function roadPreset(spec: RoadSpec): StylePresetId {
  return (
    (Object.keys(STYLE_PRESETS) as StylePresetId[]).find(
      (k) => STYLE_PRESETS[k].roles.road_surface === spec.layers.road?.road_surface,
    ) ?? 'victorian_harbor'
  );
}
export function validRoad(r: RoadReport): boolean {
  const s = r?.spec;
  return (
    !!s &&
    Array.isArray(s.center) &&
    s.center.length === 3 &&
    s.center.every(Number.isSafeInteger) &&
    [s.outer, s.approaches, s.drift, s.rise].every(
      (v, i) => Array.isArray(v) && v.length === (i === 0 ? 3 : 2) && v.every(Number.isSafeInteger),
    ) &&
    !!s.layers &&
    [r.changed, r.pages, r.deck_cells, r.deck_pages, r.preserved, s.half_span, s.opening].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) &&
    s.half_span <= 512 &&
    s.approaches.every((a) => a >= 0 && a <= 500) &&
    s.outer.every((w) => w > 0 && w <= 63) &&
    !!r.fields &&
    MATERIAL_ROLES.every((role) => typeof r.fields[role]?.[1] === 'string') &&
    Array.isArray(r.slices) &&
    r.slices.length === 1 + s.half_span * 2 + s.approaches[0] + s.approaches[1] &&
    r.slices.every((a) => Array.isArray(a) && a.length === 7 && a.every(Number.isSafeInteger)) &&
    r.slices.some((a) => a[3] === 0)
  );
}
export function roadSection(spec: RoadSpec, approved?: RoadReport): CrossSectionPlanResult {
  const [x, y, z] = spec.center;
  const preset = roadPreset(spec);
  const half = Math.floor(
    Math.min(
      spec.outer.reduce((a, b) => a + b),
      Math.min(189, spec.opening),
    ) / 2,
  );
  const draft = planBridgeCrossSection({
    leftSidewalk: spec.outer[0],
    carriageway: spec.outer[1],
    rightSidewalk: spec.outer[2],
    minCarriageway: 7,
    minSidewalk: 1,
    openingWidth: spec.opening,
    requiredApproach: 8,
    northApproach: spec.approaches[0],
    southApproach: spec.approaches[1],
    mirrored: spec.mirrored,
    northStyle: preset,
    southStyle: spec.join ? roadPreset({ ...spec, layers: { road: spec.join.south } }) : preset,
    conflictMode: spec.join?.mode,
    deckMin: [x - half, y, z - spec.half_span],
    deckMax: [x + half, y, z + spec.half_span],
  });
  if (!approved) return draft;
  const deck = approved.slices.find((a) => a[3] === 0)!;
  return {
    ...draft,
    ok: true,
    zeroWrite: false,
    deckCells: approved.deck_cells,
    deckPages: approved.deck_pages,
    interior: [deck[4], deck[5], deck[6]],
    slices: approved.slices.map(([, , z, d, left, carriageway, right]) => ({
      z,
      zone: d === 0 ? 'deck' : d < 0 ? 'north_approach' : 'south_approach',
      left,
      carriageway,
      right,
      total: left + carriageway + right,
      style: preset,
    })),
  };
}
