import type { XYZ } from './voxels';
import type { CityAsset, CityPlan } from './city-plan';
import type { GridPoint } from './world-plan';
import type { CityAssetMeta } from './city-asset';

export const jointUses = [
  'market',
  'tavern',
  'house',
  'shop',
  'school',
  'station',
  'lookout',
  'unknown',
] as const;
export type JointUse = (typeof jointUses)[number];
export type JointFace = '+X' | '-X' | '+Z' | '-Z';
export type JointPurpose = 'customer' | 'freight' | 'public' | 'resident';
export type Strategy = 'split' | 'realign' | 'terrace';
export type JointBox = [XYZ, XYZ];
export type JointRequest = {
  id: string;
  regionId: number;
  use: JointUse;
  anchor?: GridPoint;
  facing?: JointFace;
  assetId?: string;
  version?: number;
  locked?: boolean;
  state?: 'open' | 'closed' | 'removed';
};
export type JointRelation = {
  id: string;
  objectId: string;
  kind: 'lowerPier' | 'upperStreet' | 'freightOutside' | 'outdoor' | 'facePlaza';
  required: boolean;
  entranceId?: string;
  side?: JointFace;
};
export type JointSpec = {
  version: 1;
  program: JointRequest[];
  assets?: CityAssetMeta[];
  protected?: JointBox[];
  relations?: JointRelation[];
  selected?: { strategy: Strategy; digest: string };
  local?: { strategy: Strategy; digest: string; focus: string; program: JointRequest[] };
  approvals?: { id: string; digest: string }[];
};
export type JointMetrics = {
  reachable: number;
  unreachable: number;
  unknown: number;
  frontages: number;
  plazaTrips: number;
  throughTrips: number;
  indoorTrips: number;
  freightTrips: number;
  freightUnserved: number;
  steepSteps: number;
  detour: number;
  walk: number;
  climb: number;
  freightCrossings: number;
  earthwork: number;
  shortcuts: number;
  protectedChanges: number;
  unrelatedChanges: number;
};
export type JointAlternative = {
  id: string;
  strategy: Strategy;
  label: string;
  valid: boolean;
  reasons: string[];
  score: number;
  metrics: JointMetrics;
};
export type JointDoor = {
  id: string;
  at: XYZ;
  face: JointFace;
  purpose: JointPurpose;
  width: number;
  height: number;
  streetId: string;
  reserved: boolean;
  path: XYZ[];
};
export type JointObject = {
  id: string;
  regionId: number;
  use: JointUse;
  level: 'asset' | 'L1' | 'L2';
  lotId: string;
  origin: XYZ;
  bounds: JointBox;
  rotation: number;
  locked: boolean;
  state: 'open' | 'closed' | 'removed';
  assetId?: string;
  version?: number;
  doors: JointDoor[];
  support: XYZ[];
  approach: XYZ[];
};
export type JointRoute = {
  id: string;
  from: string;
  to: string;
  kind: 'indoor' | 'outdoor' | 'removed' | 'freight' | 'plaza' | 'direct' | 'shortcut';
  path: XYZ[];
  doorId?: string;
  climb: number;
  demand: number;
};
export type JointReview = {
  version: 1;
  rules?: string;
  digest: string;
  selected: string;
  alternatives: JointAlternative[];
  objects: JointObject[];
  routes: JointRoute[];
  relations: { id: string; status: 'met' | 'conflict' | 'unknown'; message: string; at?: XYZ }[];
  affected: {
    id: string;
    effect: 'direct' | 'linked' | 'review' | 'protected';
    bounds: JointBox;
  }[];
  changes: { at: XYZ; before: string; after: string; owner: string }[];
  approvals: { id: string; digest: string; reason: string; cells: XYZ[] }[];
};

export function jointProgram(
  regionId: number,
  kind: 'waterfront' | 'hillside' | 'oldtown' | 'grid' = 'waterfront',
): JointSpec {
  const uses: JointUse[] =
    kind === 'waterfront'
      ? ['market', 'tavern', 'house', 'shop']
      : kind === 'hillside'
        ? ['market', 'tavern', 'house', 'lookout']
        : ['shop', 'house', 'tavern'];
  const program = uses.map((use) => ({ id: 'r' + regionId + '-' + use, regionId, use }));
  const market = program.find((p) => p.use === 'market');
  const relations: JointRelation[] = market
    ? [
        { id: 'outside', objectId: market.id, kind: 'outdoor', required: true },
        { id: 'upper', objectId: market.id, kind: 'upperStreet', required: true },
      ]
    : [];
  if (market && kind === 'waterfront')
    relations.push({ id: 'waterside', objectId: market.id, kind: 'lowerPier', required: false });
  return { version: 1, program, relations };
}

const bounded = (n: number, a: number, b: number) => Number.isSafeInteger(n) && n >= a && n <= b;
const id = (s: string) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(s);
const xyz = (p: XYZ) =>
  Array.isArray(p) &&
  p.length === 3 &&
  p.every((v, i) => (i === 1 ? bounded(v, -2048, 2048) : bounded(v, -64, 63)));
const box = (r: JointBox) =>
  Array.isArray(r) && r.length === 2 && r.every(xyz) && r[0].every((n, i) => n <= r[1][i]!);
const object = (v: unknown, fields: string[]) =>
  !!v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.keys(v).every((k) => fields.includes(k));
const validDigest = (s: string) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const unique = <T>(a: T[], n: number, read: (t: T) => string) =>
  Array.isArray(a) && a.length <= n && new Set(a.map(read)).size === a.length;
const strategies = ['split', 'realign', 'terrace'];
const faces = ['+X', '-X', '+Z', '-Z'];
export function isJointSpec(
  value: unknown,
  city: CityPlan,
  validAsset?: (meta: CityAssetMeta, asset?: CityAsset) => boolean,
): value is JointSpec {
  const v = value as JointSpec;
  try {
    if (
      !object(v, [
        'version',
        'program',
        'assets',
        'protected',
        'relations',
        'selected',
        'approvals',
        'local',
      ]) ||
      v.version !== 1 ||
      !unique(v.program, 24, (p) => p.id) ||
      v.program.length === 0 ||
      !v.program.every(
        (p) =>
          object(p, [
            'id',
            'regionId',
            'use',
            'anchor',
            'facing',
            'assetId',
            'version',
            'locked',
            'state',
          ]) &&
          id(p.id) &&
          city.zones.some((z) => p.regionId === z.regionId) &&
          jointUses.includes(p.use) &&
          (!('anchor' in p) ||
            (!!p.anchor && p.anchor.length === 2 && p.anchor.every((n) => bounded(n, -64, 63)))) &&
          (!('facing' in p) || (!!p.facing && faces.includes(p.facing))) &&
          (!('locked' in p) || (typeof p.locked === 'boolean' && (!p.locked || !!p.anchor))) &&
          (!('state' in p) || (!!p.state && ['open', 'closed', 'removed'].includes(p.state))) &&
          (p.assetId === undefined
            ? p.version === undefined
            : city.assets.some((a) => a.id === p.assetId && a.version === p.version)),
      )
    )
      return false;
    const known = (s: string) => v.program.some((p) => p.id === s);
    if ('local' in v) {
      const { local, ...base } = v;
      if (
        !local ||
        !object(local, ['focus', 'program', 'strategy', 'digest']) ||
        !known(local.focus) ||
        !validDigest(local.digest) ||
        !strategies.includes(local.strategy) ||
        !Array.isArray(local.program) ||
        local.program.length !== v.program.length ||
        !isJointSpec({ ...base, program: local.program }, city, validAsset)
      )
        return false;
      const same = (a: JointRequest, b: JointRequest) =>
        a.id === b.id &&
        a.regionId === b.regionId &&
        a.use === b.use &&
        a.assetId === b.assetId &&
        a.version === b.version &&
        !!a.locked === !!b.locked;
      if (
        !v.program.every((r, i) => {
          const old = local.program[i]!;
          return (
            same(r, old) &&
            (r.id === local.focus
              ? !r.locked
              : r.facing === old.facing &&
                (r.state ?? 'open') === (old.state ?? 'open') &&
                String(r.anchor) === String(old.anchor))
          );
        })
      )
        return false;
    }
    if (
      'assets' in v &&
      (!v.assets ||
        !validAsset ||
        !unique(v.assets, 8, (m) => m.assetId + '@' + m.version) ||
        !v.assets.every((m) => {
          const bound = city.assets.find((a) => a.id === m.assetId && a.version === m.version);
          return !!bound && validAsset(m, bound);
        }))
    )
      return false;
    if (
      'protected' in v &&
      (!Array.isArray(v.protected) || v.protected.length > 64 || !v.protected.every(box))
    )
      return false;
    if (
      'relations' in v &&
      (!v.relations ||
        !unique(v.relations, 64, (r) => r.id) ||
        !v.relations.every(
          (r) =>
            object(r, ['id', 'objectId', 'kind', 'required', 'entranceId', 'side']) &&
            id(r.id) &&
            known(r.objectId) &&
            typeof r.required === 'boolean' &&
            (r.kind === 'freightOutside' || (!('entranceId' in r) && !('side' in r))) &&
            (!('entranceId' in r) || (!!r.entranceId && id(r.entranceId))) &&
            (!('side' in r) || (!!r.side && faces.includes(r.side))) &&
            ['outdoor', 'lowerPier', 'upperStreet', 'freightOutside', 'facePlaza'].includes(r.kind),
        ))
    )
      return false;
    if (
      'approvals' in v &&
      (!v.approvals ||
        !unique(v.approvals, 24, (a) => a.id) ||
        !v.approvals.every(
          (a) => object(a, ['id', 'digest']) && known(a.id) && validDigest(a.digest),
        ))
    )
      return false;
    return (
      !('selected' in v) ||
      (!!v.selected &&
        object(v.selected, ['strategy', 'digest']) &&
        strategies.includes(v.selected.strategy) &&
        validDigest(v.selected.digest))
    );
  } catch {
    return false;
  }
}
export function isJointReview(r: JointReview) {
  try {
    return (
      !!r &&
      r.version === 1 &&
      (r.rules === undefined || r.rules === 'owf-joint-2') &&
      validDigest(r.digest) &&
      typeof r.selected === 'string' &&
      unique(r.alternatives, 3, (a) => a.id) &&
      r.alternatives.every(
        (a) =>
          strategies.includes(a.strategy) &&
          typeof a.valid === 'boolean' &&
          Number.isFinite(a.score) &&
          typeof a.label === 'string' &&
          Array.isArray(a.reasons) &&
          a.reasons.every((s) => typeof s === 'string') &&
          Object.values(a.metrics).every((n) => Number.isSafeInteger(n) && n >= 0),
      ) &&
      (!r.selected || r.alternatives.some((a) => a.id === r.selected && a.valid)) &&
      unique(r.objects, 24, (o) => o.id) &&
      r.objects.every(
        (o) =>
          id(o.id) &&
          jointUses.includes(o.use) &&
          box(o.bounds) &&
          xyz(o.origin) &&
          ['asset', 'L1', 'L2'].includes(o.level) &&
          o.support.every(xyz) &&
          o.approach.every(xyz) &&
          unique(o.doors, 8, (d) => d.id) &&
          o.doors.every((d) => xyz(d.at) && faces.includes(d.face) && d.path.every(xyz)),
      ) &&
      unique(r.routes, 512, (p) => p.id) &&
      r.routes.every(
        (p) =>
          p.path.length > 0 &&
          p.path.every(xyz) &&
          Number.isSafeInteger(p.demand) &&
          p.demand >= 0 &&
          (p.doorId === undefined || id(p.doorId)),
      ) &&
      r.relations.every(
        (p) =>
          id(p.id) && ['met', 'conflict', 'unknown'].includes(p.status) && (!p.at || xyz(p.at)),
      ) &&
      r.affected.every((a) => box(a.bounds)) &&
      r.changes.length <= 65536 &&
      r.changes.every(
        (c) => xyz(c.at) && typeof c.before === 'string' && typeof c.after === 'string',
      ) &&
      r.approvals.every((p) => id(p.id) && validDigest(p.digest) && p.cells.every(xyz))
    );
  } catch {
    return false;
  }
}
