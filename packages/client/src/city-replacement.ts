// Pure proposal for a copy in a detached plan. The planner must still rebuild
// and check the compiled pedestrian routes, including the two outdoor checks.
import { blockState, stateParts } from './archivox/exchange-common';
import { cityState, type CityAsset } from './city-plan';
import { rotateMaterialY } from './free-build/gesture';
import {
  cityAssetFingerprint,
  doorwayDirection,
  doorwaySpan,
  projectAssetCell,
  projectEntrance,
  type CityAssetMeta,
  type CityRotation,
  type PlacedEntrance,
} from './city-asset-meta';
import type { JointBox, JointPurpose } from './joint-city';
import type { XYZ } from './voxels';
import { digest } from './world-browser/source';

export type AssetCell = [number, number, number, string];
export type ReplacementChange = { at: XYZ; before: string | null; after: string | null };
export interface ReplacementInput {
  asset: CityAsset;
  meta: CityAssetMeta;
  instance: {
    id: string;
    version: number;
    origin: XYZ;
    rotation: CityRotation;
    level: 'L1' | 'L2';
    bounds: JointBox;
    blocks: AssetCell[];
    locked?: boolean;
  };
  connections: { entranceId: string; streetId: string; at: XYZ; purpose?: JointPurpose }[];
  // Each external column has a known supporting block and known air above it.
  // Missing columns are unknown. Nothing outside this list can be written.
  outside: { at: XYZ; clearance: number }[];
  protected?: JointBox[];
  dependencies?: {
    id: string;
    version: number;
    digest: string;
    owners: string[];
    locked?: boolean;
  }[];
  edits?: ReplacementChange[];
}
export type ReplacementPreview = {
  status: 'ready' | 'confirm' | 'blocked';
  fingerprint: string;
  assetFingerprint: string;
  diff: ReplacementChange[];
  interior: ReplacementChange[];
  entrances: PlacedEntrance[];
  affected: string[];
  paths: { entranceId: string; streetId: string; path: XYZ[] }[];
  issues: { message: string; at?: XYZ }[];
};
const key = (p: XYZ) => p.join(',');
const column = ([x, , z]: XYZ) => x + ',' + z;
const axes = [0, 1, 2] as const;
const id = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(v);
const coord = (v: XYZ) =>
  Array.isArray(v) &&
  v.length === 3 &&
  axes.every((i) => Number.isInteger(v[i]) && v[i] >= -2147483648 && v[i] <= 2147483647);
const box = (b: JointBox) =>
  Array.isArray(b) &&
  b.length === 2 &&
  coord(b[0]) &&
  coord(b[1]) &&
  axes.every((i) => b[0][i] <= b[1][i]);
const contains = (b: JointBox, p: XYZ) => axes.every((i) => b[0][i] <= p[i] && b[1][i] >= p[i]);
const fingerprint = async (value: unknown) =>
  digest(new TextEncoder().encode(JSON.stringify(value)));
const ordered = (a: XYZ, b: XYZ) => a[1] - b[1] || a[2] - b[2] || a[0] - b[0];
const cmp = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1);
const placed = (p: XYZ, s: string): AssetCell => [...p, s];
const point = ([x, y, z]: AssetCell): XYZ => [x, y, z];
const offset = ([x, y, z]: XYZ, [dx, dy, dz]: XYZ, n = 1): XYZ => [
  x + n * dx,
  y + n * dy,
  z + n * dz,
];
const up: XYZ = [0, 1, 0];
const maxCells = 65536;

function rotatedState(s: string, rotation: CityRotation) {
  if (!rotation) return s;
  const { name, properties } = stateParts(s);
  const facing = properties.facing;
  if (
    Object.keys(properties).some((k) =>
      ['north', 'east', 'south', 'west', 'rotation', 'orientation', 'direction'].includes(k),
    ) ||
    (facing && !['up', 'down', 'north', 'east', 'south', 'west'].includes(facing)) ||
    (properties.shape && !name.endsWith('_stairs'))
  )
    throw Error('无法无损旋转方块方向，请核对 ' + name);
  let material: ReturnType<typeof rotateMaterialY> = { id: name, properties };
  for (let i = 0; i < rotation; i += 90) material = rotateMaterialY(material);
  return blockState(
    name,
    Object.fromEntries(Object.entries(material.properties ?? {}).map(([k, v]) => [k, String(v)])),
  );
}
function openDoor(cells: Map<string, AssetCell>, p: XYZ) {
  const lower = cells.get(key(offset(p, up))),
    upper = cells.get(key(offset(p, up, 2)));
  if (!lower || !upper) return false;
  const a = stateParts(lower[3]),
    b = stateParts(upper[3]);
  return (
    a.name.endsWith('_door') &&
    b.name === a.name &&
    a.properties.half === 'lower' &&
    b.properties.half === 'upper' &&
    a.properties.facing === b.properties.facing &&
    a.properties.hinge === b.properties.hinge &&
    (a.name !== 'minecraft:iron_door' ||
      (a.properties.open === 'true' && b.properties.open === 'true'))
  );
}
function compare(before: Map<string, AssetCell>, after: Map<string, AssetCell>) {
  const result: ReplacementChange[] = [];
  for (const k of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(k),
      b = after.get(k);
    if (a?.[3] !== b?.[3])
      result.push({ at: point(a ?? b!), before: a?.[3] ?? null, after: b?.[3] ?? null });
  }
  if (result.length > maxCells) throw Error('替换影响超过 65,536 格，请拆分');
  return result.sort((a, b) => ordered(a.at, b.at));
}
function validate(r: ReplacementInput) {
  const v = r.instance;
  if (
    !id(v.id) ||
    !Number.isSafeInteger(v.version) ||
    v.version < 1 ||
    v.version === Number.MAX_SAFE_INTEGER ||
    !['L1', 'L2'].includes(v.level) ||
    !box(v.bounds) ||
    !coord(v.origin) ||
    ![0, 90, 180, 270].includes(v.rotation) ||
    !v.blocks.length ||
    v.blocks.length > maxCells ||
    r.connections.length > 8 ||
    r.outside.length > maxCells ||
    (r.protected?.length ?? 0) > 64 ||
    (r.dependencies?.length ?? 0) > 64 ||
    (r.edits?.length ?? 0) > maxCells ||
    r.protected?.some((b) => !box(b))
  )
    throw Error('白模范围、版本或替换数量无效');
  for (const d of r.dependencies ?? [])
    if (
      !id(d.id) ||
      !d.digest ||
      d.digest.length > 128 ||
      !Number.isSafeInteger(d.version) ||
      d.version < 1 ||
      !d.owners.includes(v.id) ||
      !d.owners.every(id) ||
      d.owners.length > 24 ||
      new Set(d.owners).size !== d.owners.length
    )
      throw Error('共享平台依赖无效');
  if (new Set(r.dependencies?.map((d) => d.id)).size !== (r.dependencies?.length ?? 0))
    throw Error('共享平台编号重复');
}

async function evaluate(source: ReplacementInput) {
  const r = structuredClone(source);
  validate(r);
  const { asset, meta, instance: v } = r;
  const assetFingerprint = await cityAssetFingerprint(asset, meta);
  const issues: ReplacementPreview['issues'] = [];
  const issue = (message: string, at?: XYZ) => {
    if (issues.length < 64) issues.push({ message, at });
  };
  const affected = [...new Set([v.id, ...(r.dependencies ?? []).flatMap((d) => d.owners)])].sort();
  if (v.locked || r.dependencies?.some((d) => d.locked)) issue('对象或共用平台已锁定，请一起复核');
  const before = new Map<string, AssetCell>();
  for (const c of v.blocks) {
    const p = point(c);
    if (
      c.length !== 4 ||
      !coord(p) ||
      !contains(v.bounds, p) ||
      before.has(key(p)) ||
      cityState(c[3]) !== c[3]
    )
      throw Error('原实例含无效或重复成员');
    before.set(key(p), c);
  }
  const original = new Map<string, AssetCell>();
  const palette = asset.palette.map((s) => rotatedState(s, v.rotation));
  for (const [x, y, z, i] of asset.blocks) {
    const p = projectAssetCell([x, y, z], asset.size, v.origin, v.rotation);
    if (!contains(v.bounds, p)) issue('素材超出原建筑预留范围', p);
    original.set(key(p), placed(p, palette[i]!));
  }
  const body = new Map(original);
  const edits = new Set<string>();
  for (const e of r.edits ?? []) {
    const k = key(e.at);
    if (
      !coord(e.at) ||
      !contains(v.bounds, e.at) ||
      edits.has(k) ||
      (body.get(k)?.[3] ?? null) !== e.before ||
      e.before === e.after ||
      (e.after !== null && cityState(e.after) !== e.after)
    )
      throw Error('室内修改与预览前的方块不符');
    edits.add(k);
    if (e.after === null) body.delete(k);
    else body.set(k, placed(e.at, e.after));
  }
  const entrances = meta.entrances.map((d) => projectEntrance(d, asset.size, v.origin, v.rotation));
  const columns = new Map<string, ReplacementInput['outside'][number]>();
  for (const c of r.outside) {
    if (
      !coord(c.at) ||
      !Number.isSafeInteger(c.clearance) ||
      c.clearance < 0 ||
      c.clearance > 512 ||
      columns.has(column(c.at))
    )
      throw Error('外接平台足面或净空不明确，重叠层请使用立体通行复核');
    columns.set(column(c.at), c);
  }
  const paths: ReplacementPreview['paths'] = [];
  const additions = new Map<string, AssetCell>();
  const surfaces = new Map<string, number>();
  for (const link of r.connections) {
    if (!coord(link.at) || !id(link.streetId) || !entrances.some((d) => d.id === link.entranceId))
      issue('指定街段缺少对应的已知入口', link.at);
  }
  for (const door of entrances) {
    const matches = r.connections.filter((c) => c.entranceId === door.id);
    const link = matches[0];
    if (
      !link ||
      matches.length !== 1 ||
      !coord(link.at) ||
      (door.streetId && door.streetId !== link.streetId) ||
      (link.purpose && door.purpose !== link.purpose)
    ) {
      issue('请为入口 ' + door.id + ' 确认唯一的目标街段及用途', door.at);
      continue;
    }
    const [x, y, z] = door.at;
    const dir = doorwayDirection(door.face);
    const n = (link.at[0] - x) * dir[0] + (link.at[2] - z) * dir[2];
    const rise = link.at[1] - y;
    if (
      n < 1 ||
      n > 32 ||
      Math.abs(rise) > Math.min(n, 2) ||
      x + dir[0] * n !== link.at[0] ||
      z + dir[2] * n !== link.at[2]
    ) {
      issue('高差或转弯超出直连范围，需要重新选址或规划支路', door.at);
      continue;
    }
    const path: XYZ[] = [];
    for (const foot of doorwaySpan({ ...door, local: door.at })) {
      if (!body.has(key(foot))) {
        issue('门槛缺少实体支撑', foot);
        continue;
      }
      const passable = openDoor(body, foot);
      for (let h = 1; h <= door.height; h++) {
        const q = offset(foot, up, h),
          k = key(q);
        if (passable && h <= 2) continue;
        if (!body.has(k)) continue;
        if (edits.has(k)) {
          issue('指定修改仍然堵住入口', q);
          continue;
        }
        if (body.get(k)![3].split('[')[0]?.endsWith('_door')) {
          issue('门缺少配对或不可通行，请核实门扇', q);
          continue;
        }
        body.delete(k); // proposed copy only. Mandatory approval below.
      }
      if (key(foot) === key(door.at)) path.push(foot);
      for (let j = 1; j <= n; j++) {
        const p = offset(foot, dir, j);
        p[1] += Math.sign(rise) * Math.min(j, Math.abs(rise));
        const c = columns.get(column(p));
        if (!c || !coord(p)) {
          issue('缺少外接足面观测', p);
          break;
        }
        const fill = p[1] - c.at[1];
        if (fill < 0 || fill > 4 || c.clearance < fill + door.height || (j === n && fill !== 0)) {
          issue('道路落点、支撑或净空不符合入口要求', p);
          break;
        }
        if (surfaces.has(column(p)) && surfaces.get(column(p)) !== p[1]) {
          issue('两个入口要求的外接高度冲突', p);
          break;
        }
        surfaces.set(column(p), p[1]);
        for (let h = 1; h <= fill; h++) {
          const q = offset(c.at, up, h);
          if (contains(v.bounds, q) || original.has(key(q)) || before.has(key(q)))
            issue('外接台阶侵入建筑范围，请人工核对', q);
          else additions.set(key(q), placed(q, 'minecraft:stone'));
        }
        if (key(foot) === key(door.at)) path.push(p);
      }
    }
    if (path.length === n + 1) paths.push({ entranceId: door.id, streetId: link.streetId, path });
  }
  const interior = compare(original, body);
  const output = new Map([...body, ...additions]);
  if (output.size > maxCells) throw Error('实例超过单件预算');
  const diff = compare(before, output);
  for (const e of [...diff, ...interior])
    if (r.protected?.some((b) => contains(b, e.at))) issue('涉及受保护位置', e.at);
  const revision = await fingerprint([
    assetFingerprint,
    v.id,
    v.version,
    v.level,
    v.bounds,
    v.origin,
    v.rotation,
    v.locked,
    [...before.values()].sort((a, b) => ordered(point(a), point(b))),
    r.connections.slice().sort((a, b) => cmp(a.entranceId, b.entranceId)),
    r.outside.slice().sort((a, b) => ordered(a.at, b.at)),
    r.protected,
    r.dependencies,
    interior,
    diff,
  ]);
  const preview: ReplacementPreview = {
    status: issues.length ? 'blocked' : interior.length ? 'confirm' : 'ready',
    fingerprint: revision,
    assetFingerprint,
    entrances,
    affected,
    issues,
    diff,
    interior,
    paths,
  };
  return { preview, copy: [...output.values()].sort((a, b) => ordered(point(a), point(b))) };
}

const issued = new WeakMap<ReplacementPreview, string>();
const approvals = new WeakMap<object, string>();
export async function previewReplacement(input: ReplacementInput) {
  const { preview } = await evaluate(input);
  issued.set(preview, JSON.stringify(preview));
  return preview;
}
export interface PlayerConfirmation {
  readonly fingerprint: string;
}
// This approval is deliberately process local and one-shot. The Rust planner
// must independently approve its final changed cells and rerun path checks.
export function confirmReplacement(
  preview: ReplacementPreview,
  click: MouseEvent,
): PlayerConfirmation {
  // A panel moved to another native window has another realm. Use the
  // browser's native brand check, not a caller-supplied constructor or flag.
  const error = '请由玩家核对当前差异并点击确认';
  try {
    MouseEvent.prototype.getModifierState.call(click, 'Alt');
  } catch {
    throw Error(error);
  }
  if (
    click.type !== 'click' ||
    !click.isTrusted ||
    !click.currentTarget ||
    preview.status !== 'confirm' ||
    issued.get(preview) !== JSON.stringify(preview)
  )
    throw Error(error);
  issued.delete(preview);
  const receipt = Object.freeze({ fingerprint: preview.fingerprint });
  approvals.set(receipt, receipt.fingerprint);
  return receipt;
}
export async function applyReplacement(
  input: ReplacementInput,
  shown: ReplacementPreview,
  receipt?: PlayerConfirmation,
) {
  const snapshot = structuredClone(input);
  const { preview, copy } = await evaluate(snapshot);
  if (JSON.stringify(snapshot) !== JSON.stringify(input))
    throw Error('复核时资产或依赖已变化，请重新预览');
  if (preview.status === 'blocked') throw Error(preview.issues[0]?.message ?? '替换受阻');
  if (
    preview.fingerprint !== shown.fingerprint ||
    JSON.stringify(shown) !== JSON.stringify(preview)
  )
    throw Error('版本、外接平台或实际差异已变化，请重新预览');
  if (preview.status === 'confirm') {
    if (!receipt || approvals.get(receipt) !== preview.fingerprint)
      throw Error('开门、拆墙或改动室内需要玩家确认');
    approvals.delete(receipt);
  }
  return {
    instanceId: snapshot.instance.id,
    version: snapshot.instance.version + 1,
    blocks: copy,
    review: preview,
    requiresRouteReview: true as const,
  };
}
