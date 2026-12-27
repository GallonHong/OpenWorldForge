import { townHouses, isTownHouse } from './town-houses';
import { isJointReview, isJointSpec, type JointSpec, type JointReview } from './joint-city';
import { isCityAssetMeta } from './city-asset';
export * from './joint-city';
export { isTownHouse };
import fixture from '../../../contracts/world-city.example.json';
import type { GridPoint, PlanDocument, PlanRegion } from './world-plan';
import type { EntranceMark } from './library/types';
import type { XYZ } from './voxels';
import { stateParts, blockState } from './archivox/exchange-common';

export interface CityZone {
  landmarks?: boolean;
  regionId: number;
  style: 'grid' | 'waterfront' | 'hillside' | 'oldtown';
  spacing: number;
  lotWidth: number;
  depth: number;
  paving: 'stone' | 'brick' | 'gravel' | 'town';
}
export interface CityStreet {
  id: number;
  points: GridPoint[];
  width: number;
  bridge?: boolean;
}
export interface CityAsset {
  id: string;
  version: number;
  digest: string;
  name: string;
  size: XYZ;
  entrance: EntranceMark;
  palette: string[];
  blocks: [number, number, number, number][];
}
export type CityPin = Pick<CityBuilding, 'lotId' | 'assetId' | 'version' | 'origin' | 'rotation'>;
export interface CityPlan {
  joint?: JointSpec;
  pins?: CityPin[];
  mode: 'auto' | 'semi' | 'manual';
  zones: CityZone[];
  streets: CityStreet[];
  assets: CityAsset[];
  omit?: string[];
  width: number;
}
export interface CityLot {
  id: string;
  regionId: number;
  cells: GridPoint[];
  frontage: GridPoint[];
  reason: string;
}
export interface CityBuilding {
  lotId: string;
  assetId: string;
  version: number;
  origin: XYZ;
  size: XYZ;
  rotation: number;
  entrance: XYZ;
  path: XYZ[];
}
export interface CityIssue {
  code: string;
  message: string;
  at: GridPoint | null;
}
export type StreetTier = 'main' | 'lane' | 'path' | 'pier';
export type CityPlace = {
  regionId: number;
  kind: 'pier' | 'fishMarket' | 'tavern' | 'lookout';
  at: XYZ;
  lotId?: string;
};
export const builtInPlaces = {
  'owf-fish-market': '鱼市',
  'owf-tavern': '酒馆',
  'owf-lookout': '观景台',
} as const;
export function builtInName(assetId: string, version: number) {
  return version === 1 && Object.hasOwn(builtInPlaces, assetId)
    ? builtInPlaces[assetId as keyof typeof builtInPlaces]
    : undefined;
}
export interface StreetGrade {
  relief: number;
  ascent: number;
  descent: number;
  maxStep: number;
  maxCut: number;
  maxFill: number;
  switchbacks: number;
  maxRunRise?: number;
}
function validGrade(g: StreetGrade) {
  return (
    !!g &&
    typeof g === 'object' &&
    !Array.isArray(g) &&
    [g.relief, g.ascent, g.descent, g.maxStep, g.maxCut, g.maxFill, g.switchbacks].every(id) &&
    (!Object.hasOwn(g, 'maxRunRise') || (g.maxRunRise !== undefined && id(g.maxRunRise)))
  );
}
export interface CityPreview {
  joint?: JointReview;
  places?: CityPlace[];
  streets: {
    tier?: StreetTier;
    grade?: StreetGrade;
    id: string;
    manual: boolean;
    width: number;
    points: XYZ[];
  }[];
  roadCells: GridPoint[];
  junctions: XYZ[];
  lots: CityLot[];
  buildings: CityBuilding[];
  issues: CityIssue[];
  valid: boolean;
}
const int = (value: number, min: number, max: number) =>
  Number.isSafeInteger(value) && value >= min && value <= max;
const id = (n: number) => int(n, 0, 0xffffffff);
const text = (s: string, max: number) =>
  typeof s === 'string' && !!s.trim() && [...s].length <= max && !/[\x00-\x1f\x7f-\x9f]/.test(s);
const object = (v: unknown, fields: string[]) =>
  !!v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.keys(v).every((k) => fields.includes(k));
const xz = (p: GridPoint) => Array.isArray(p) && p.length === 2 && p.every((v) => int(v, -64, 63));
const xyz = (p: XYZ) =>
  Array.isArray(p) && p.length === 3 && xz([p[0], p[2]]) && int(p[1], -2048, 2048);
const list = <T>(items: T[], max: number, fn: (item: T) => boolean) =>
  Array.isArray(items) && items.length <= max && items.every(fn);
const dimensions = (p: XYZ) =>
  Array.isArray(p) &&
  p.length === 3 &&
  p.every((v) => int(v, 1, 128)) &&
  p[0] * p[1] * p[2] <= 65536;
const identifier = (s: string) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(s);
const lotId = (s: string) => typeof s === 'string' && /^[\x21-\x7e]{1,64}$/.test(s);
export function cityState(state: string) {
  const { name, properties } = stateParts(state);
  if (
    !name.startsWith('minecraft:') ||
    /^minecraft:(?:(?:cave_|void_)?air|structure_void)$/.test(name)
  )
    throw Error('商铺仅支持原版非空气方块');
  return blockState(name, properties);
}
export function isCityAsset(value: unknown): value is CityAsset {
  const a = value as CityAsset;
  if (
    !object(a, ['id', 'version', 'name', 'size', 'digest', 'entrance', 'palette', 'blocks']) ||
    !identifier(a.id) ||
    !int(a.version, 1, Number.MAX_SAFE_INTEGER) ||
    !text(a.name, 128) ||
    typeof a.digest !== 'string' ||
    !/^[A-Za-z0-9:_-]{1,128}$/.test(a.digest) ||
    !dimensions(a.size) ||
    !object(a.entrance, ['local', 'face']) ||
    !['+X', '-X', '+Z', '-Z'].includes(a.entrance.face) ||
    !Array.isArray(a.entrance.local) ||
    a.entrance.local.length !== 3 ||
    !a.entrance.local.every((n, i) => int(n, 0, a.size[i]! - 1)) ||
    !Array.isArray(a.palette) ||
    !a.palette.length ||
    a.palette.length > 8192 ||
    !Array.isArray(a.blocks) ||
    !a.blocks.length ||
    a.blocks.length > 65536
  )
    return false;
  try {
    if (!a.palette.every((state) => cityState(state) === state)) return false;
  } catch {
    return false;
  }
  const slots = new Set<number>();
  return a.blocks.every((b) => {
    if (
      !Array.isArray(b) ||
      b.length !== 4 ||
      !b.slice(0, 3).every((n, i) => int(n, 0, a.size[i]! - 1)) ||
      !int(b[3], 0, a.palette.length - 1)
    )
      return false;
    const slot = (b[1] * a.size[2] + b[2]) * a.size[0] + b[0];
    if (slots.has(slot)) return false;
    slots.add(slot);
    return true;
  });
}
export function bridgeAxis(points: GridPoint[]) {
  if (points.length !== 2) return false;
  const [x, z] = points[0]!,
    [u, v] = points[1]!;
  return (x === u) !== (z === v);
}
export const cityWidths = [3, 5, 7, 9, 11, 13];
export function isCityPlan(value: unknown): value is CityPlan {
  const g = value as CityPlan;
  return (
    object(g, ['mode', 'zones', 'streets', 'assets', 'omit', 'width', 'pins', 'joint']) &&
    (!Object.hasOwn(g, 'joint') || isJointSpec(g.joint, g, isCityAssetMeta)) &&
    ['auto', 'semi', 'manual'].includes(g.mode) &&
    cityWidths.includes(g.width) &&
    list(
      g.zones,
      12,
      (z) =>
        object(z, ['regionId', 'style', 'spacing', 'lotWidth', 'depth', 'paving', 'landmarks']) &&
        (!Object.hasOwn(z, 'landmarks') || typeof z.landmarks === 'boolean') &&
        id(z.regionId) &&
        ['grid', 'waterfront', 'hillside', 'oldtown'].includes(z.style) &&
        int(z.spacing, 12, 64) &&
        int(z.lotWidth, 5, 48) &&
        int(z.depth, 5, 48) &&
        ['stone', 'brick', 'gravel', 'town'].includes(z.paving),
    ) &&
    g.zones.length > 0 &&
    new Set(g.zones.map((z) => z.regionId)).size === g.zones.length &&
    list(
      g.streets,
      32,
      (r) =>
        object(r, ['id', 'points', 'width', 'bridge']) &&
        id(r.id) &&
        (r.width === 1 || cityWidths.includes(r.width)) &&
        list(r.points, 64, xz) &&
        r.points.length >= 2 &&
        (!Object.hasOwn(r, 'bridge') ||
          (typeof r.bridge === 'boolean' &&
            (!r.bridge || (r.width === 13 && bridgeAxis(r.points))))) &&
        r.points.every(([x, z], i, a) => i === 0 || x !== a[i - 1]![0] || z !== a[i - 1]![1]),
    ) &&
    new Set(g.streets.map((r) => r.id)).size === g.streets.length &&
    (g.mode === 'auto' || g.streets.length > 0) &&
    list(g.assets, 8, isCityAsset) &&
    g.assets.reduce((n, a) => n + a.blocks.length, 0) <= 65536 &&
    new Set(g.assets.map((a) => a.id + '@' + a.version)).size === g.assets.length &&
    (!Object.hasOwn(g, 'omit') ||
      (!!g.omit && list(g.omit, 512, lotId) && new Set(g.omit).size === g.omit.length)) &&
    (!Object.hasOwn(g, 'pins') ||
      (!!g.pins &&
        list(
          g.pins,
          512,
          (p) =>
            object(p, ['lotId', 'assetId', 'version', 'origin', 'rotation']) &&
            lotId(p.lotId) &&
            !g.omit?.includes(p.lotId) &&
            xyz(p.origin) &&
            [0, 90, 180, 270].includes(p.rotation) &&
            (!!builtInName(p.assetId, p.version) ||
              g.assets.some((a) => a.id === p.assetId && a.version === p.version)),
        ) &&
        new Set(g.pins.map((p) => p.lotId)).size === g.pins.length))
  );
}
export function isCityPreview(value: unknown): value is CityPreview {
  const c = value as CityPreview;
  if (
    !c ||
    (Object.hasOwn(c, 'joint') && (!c.joint || !isJointReview(c.joint))) ||
    typeof c.valid !== 'boolean' ||
    !list(c.roadCells, 16384, xz) ||
    !list(c.junctions, 16384, xyz) ||
    !list(
      c.streets,
      16384,
      (s) =>
        !!s &&
        text(s.id, 128) &&
        typeof s.manual === 'boolean' &&
        (!Object.hasOwn(s, 'tier') ||
          (!!s.tier && ['main', 'lane', 'path', 'pier'].includes(s.tier))) &&
        (!Object.hasOwn(s, 'grade') || (!!s.grade && validGrade(s.grade))) &&
        int(s.width, 1, 128) &&
        list(s.points, 16384, xyz),
    ) ||
    !list(
      c.lots,
      16384,
      (l) =>
        !!l &&
        lotId(l.id) &&
        id(l.regionId) &&
        list(l.cells, 16384, xz) &&
        list(l.frontage, 16384, xz) &&
        typeof l.reason === 'string',
    ) ||
    !list(
      c.issues,
      16384,
      (i) =>
        !!i &&
        typeof i.code === 'string' &&
        typeof i.message === 'string' &&
        (i.at === null || xz(i.at)),
    )
  )
    return false;
  const ids = new Set(c.lots.map((l) => l.id));
  return (
    ids.size === c.lots.length &&
    (!Object.hasOwn(c, 'places') ||
      (!!c.places &&
        list(
          c.places,
          16384,
          (p) =>
            !!p &&
            id(p.regionId) &&
            ['pier', 'fishMarket', 'tavern', 'lookout'].includes(p.kind) &&
            xyz(p.at) &&
            (!Object.hasOwn(p, 'lotId') || (!!p.lotId && ids.has(p.lotId))),
        ))) &&
    list(
      c.buildings,
      16384,
      (b) =>
        !!b &&
        ids.has(b.lotId) &&
        identifier(b.assetId) &&
        int(b.version, 1, Number.MAX_SAFE_INTEGER) &&
        xyz(b.origin) &&
        dimensions(b.size) &&
        [0, 90, 180, 270].includes(b.rotation) &&
        xyz(b.entrance) &&
        list(b.path, 16384, xyz),
    )
  );
}
export const defaultCityZone = (regionId: number): CityZone => ({
  regionId,
  style: 'waterfront',
  landmarks: true,
  spacing: 28,
  lotWidth: 9,
  depth: 9,
  paving: 'stone',
});
export const newCityPlan = (regions: PlanRegion[]): CityPlan => ({
  mode: 'auto',
  width: 5,
  assets: [],
  streets: [],
  zones: regions.filter((r) => r.enabled && r.kind === 'reserve').map((r) => defaultCityZone(r.id)),
});
// Explicit demo only. This is an actual small blueprint, not a stand-in at a missing library reference.
export function demoShop(): CityAsset {
  const shop = fixture.city.assets[0];
  if (!isCityAsset(shop)) throw Error('示例商铺无效');
  return structuredClone(shop);
}
export function cityExample(shops = false, mode: CityPlan['mode'] = 'auto'): PlanDocument {
  const { city: raw, regions, seed } = structuredClone(fixture);
  const city: unknown = raw;
  if (!isCityPlan(city)) throw Error('城市示例无效');
  city.mode = mode;
  if (!shops) city.assets = [];
  if (mode !== 'auto')
    city.streets = [
      {
        id: 1,
        width: 5,
        points:
          mode === 'manual'
            ? [
                [15, -48],
                [54, -48],
                [54, 50],
                [15, 50],
                [15, -48],
              ]
            : [
                [35, -44],
                [35, 44],
              ],
      },
    ];
  return { version: 1, seed, regions: regions as unknown as PlanRegion[], city };
}
export function bridgeExample(): PlanDocument {
  const doc = cityExample(true, 'semi');
  doc.regions[0]!.outer = [
    [10, -54],
    [60, -54],
    [60, 56],
    [10, 56],
    [10, 8],
    [-28, 8],
    [-28, -8],
    [10, -8],
  ];
  doc.city!.streets = [
    {
      id: 3,
      width: 13,
      bridge: true,
      points: [
        [-26, 0],
        [26, 0],
      ],
    },
  ];
  return doc;
}
export function townExample(style: 'waterfront' | 'hillside'): PlanDocument {
  const doc = cityExample(false);
  doc.city!.assets = townHouses();
  const harbor = style === 'waterfront';
  const region = doc.regions[0]!;
  region.name = harbor ? '渔港小镇' : '山城';
  region.outer = harbor
    ? [
        [-16, -56],
        [59, -56],
        [59, 56],
        [-16, 56],
      ]
    : [
        [12, -56],
        [61, -56],
        [61, 56],
        [12, 56],
      ];
  doc.city!.zones = [
    {
      regionId: region.id,
      style,
      landmarks: true,
      spacing: 28,
      lotWidth: 8,
      depth: 9,
      paving: 'town',
    },
  ];
  return doc;
}
