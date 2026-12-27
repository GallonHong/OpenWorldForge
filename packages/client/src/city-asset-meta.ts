import { isCityAsset, type CityAsset } from './city-plan';
import type { EntranceMark } from './library/types';
import type { XYZ } from './voxels';
import { digest } from './world-browser/source';

import { jointUses as assetUses, type JointUse, type JointPurpose } from './joint-city';
export { assetUses };
export type CityAssetUse = JointUse;
export type CityEntrance = EntranceMark & {
  id: string;
  purpose: JointPurpose;
  width: number;
  height: number;
  streetId?: string;
};
export interface CityAssetMeta {
  schema: 1;
  assetId: string;
  version: number;
  digest: string;
  use: CityAssetUse;
  entrances: CityEntrance[];
}
export type CityRotation = 0 | 90 | 180 | 270;
export type PlacedEntrance = Omit<CityEntrance, 'local'> & { at: XYZ };

const axes = [0, 1, 2] as const;
const directions: Record<EntranceMark['face'], XYZ> = {
  '+X': [1, 0, 0],
  '-X': [-1, 0, 0],
  '+Z': [0, 0, 1],
  '-Z': [0, 0, -1],
};
const clockwise: EntranceMark['face'][] = ['-Z', '+X', '+Z', '-X'];
const roles = ['customer', 'freight', 'public', 'resident'];
const id = (s: unknown) => typeof s === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(s);
const bounded = (v: number, low: number, high: number) =>
  Number.isInteger(v) && v >= low && v <= high;
const exact = (obj: unknown, keys: string[]) =>
  !!obj &&
  typeof obj === 'object' &&
  !Array.isArray(obj) &&
  Object.keys(obj).every((key) => keys.includes(key));
const inside = (p: XYZ, size: XYZ) =>
  Array.isArray(p) && p.length === 3 && axes.every((i) => bounded(p[i], 0, size[i] - 1));
export const doorwayDirection = (face: EntranceMark['face']): XYZ => [...directions[face]];
// Local coordinates name the supporting block, not the occupant's feet.
// For even widths the extra cell is on the right when looking outwards.
export function doorwaySpan(mark: EntranceMark & { width: number }): XYZ[] {
  const [x, y, z] = mark.local,
    [dx, , dz] = directions[mark.face];
  return Array.from({ length: mark.width }, (_, i) => {
    const shift = i - Math.floor((mark.width - 1) / 2);
    return [x - dz * shift, y, z + dx * shift];
  });
}
export function isCityAssetMeta(value: unknown, asset?: CityAsset): value is CityAssetMeta {
  const m = value as CityAssetMeta;
  if (
    !exact(value, ['schema', 'assetId', 'version', 'digest', 'use', 'entrances']) ||
    m.schema !== 1 ||
    typeof m.assetId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(m.assetId) ||
    !bounded(m.version, 1, Number.MAX_SAFE_INTEGER) ||
    typeof m.digest !== 'string' ||
    !/^[a-zA-Z0-9:_-]{1,128}$/.test(m.digest) ||
    !assetUses.includes(m.use) ||
    !Array.isArray(m.entrances) ||
    !bounded(m.entrances.length, 1, 8)
  )
    return false;
  if (
    asset !== undefined &&
    (!isCityAsset(asset) ||
      m.assetId !== asset.id ||
      m.digest !== asset.digest ||
      m.version !== asset.version)
  )
    return false;
  const used = new Set<string>(),
    ids = new Set<string>();
  const solid = asset && new Set(asset.blocks.map(([x, y, z]) => [x, y, z].join(',')));
  const limits: XYZ = asset?.size ?? [128, 128, 128];
  for (const door of m.entrances) {
    if (
      !exact(door, ['id', 'local', 'face', 'purpose', 'width', 'height', 'streetId']) ||
      !id(door.id) ||
      ids.has(door.id) ||
      !roles.includes(door.purpose) ||
      !clockwise.includes(door.face) ||
      !inside(door.local, limits) ||
      !bounded(door.width, 1, 8) ||
      !bounded(door.height, 2, 8) ||
      (door.streetId !== undefined && !id(door.streetId)) ||
      door.local[1] + door.height >= limits[1]
    )
      return false;
    ids.add(door.id);
    const axis = door.face.endsWith('X') ? 0 : 2;
    if (
      door.face[0] === '-' ? door.local[axis] !== 0 : asset && door.local[axis] !== limits[axis] - 1
    )
      return false;
    for (const p of doorwaySpan(door)) {
      const k = p.join(',');
      if (!inside(p, limits) || used.has(k) || (solid && !solid.has(k))) return false;
      used.add(k);
    }
  }
  return true;
}
export function cityAssetMeta(asset: CityAsset, use: CityAssetUse = 'unknown'): CityAssetMeta {
  const meta: CityAssetMeta = {
    schema: 1,
    assetId: asset.id,
    version: asset.version,
    digest: asset.digest,
    use,
    entrances: [
      {
        id: 'primary',
        ...structuredClone(asset.entrance),
        purpose: 'customer',
        width: 1,
        height: 2,
      },
    ],
  };
  if (!isCityAssetMeta(meta, asset)) throw Error('原入口不在有效边界或门槛缺少支撑，请复核该版本');
  return meta;
}

export function projectAssetCell(local: XYZ, size: XYZ, origin: XYZ, rotation: CityRotation): XYZ {
  if (
    !Array.isArray(size) ||
    size.length !== 3 ||
    !axes.every((i) => bounded(size[i], 1, 128)) ||
    !inside(local, size) ||
    !Array.isArray(origin) ||
    origin.length !== 3 ||
    ![0, 90, 180, 270].includes(rotation)
  )
    throw Error('素材变换参数无效');
  const [x, y, z] = local;
  // Same bounding-box minimum as Rust city/lots.rs, RotationY::Deg90=(-z,y,x).
  const rotated: XYZ =
    rotation === 0
      ? [x, y, z]
      : rotation === 90
        ? [size[2] - 1 - z, y, x]
        : rotation === 180
          ? [size[0] - 1 - x, y, size[2] - 1 - z]
          : [z, y, size[0] - 1 - x];
  const world = axes.map((i) => origin[i] + rotated[i]) as XYZ;
  if (world.some((v) => !bounded(v, -2147483648, 2147483647))) throw Error('素材变换超出坐标范围');
  return world;
}
export function projectEntrance(
  mark: CityEntrance,
  size: XYZ,
  origin: XYZ,
  rotation: CityRotation,
): PlacedEntrance {
  const { local, face, ...other } = mark;
  const at = projectAssetCell(local, size, origin, rotation);
  if (!clockwise.includes(face)) throw Error('入口朝向无效');
  return { ...other, at, face: clockwise[(clockwise.indexOf(face) + rotation / 90) % 4]! };
}

export async function cityAssetFingerprint(asset: CityAsset, meta: CityAssetMeta) {
  if (!isCityAssetMeta(meta, asset)) throw Error('素材版号、摘要或入口信息无效');
  const entrances = meta.entrances
    .map((d) => [d.id, d.local, d.face, d.purpose, d.width, d.height, d.streetId])
    .sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
  const cells = asset.blocks
    .map(([x, y, z, i]) => [x, y, z, asset.palette[i]] as const)
    .sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[0] - b[0]);
  return digest(
    new TextEncoder().encode(
      JSON.stringify([
        meta.schema,
        asset.id,
        asset.version,
        asset.digest,
        asset.size,
        asset.entrance.local,
        asset.entrance.face,
        meta.use,
        entrances,
        cells,
      ]),
    ),
  );
}
type Store = Pick<Storage, 'getItem' | 'setItem'>;
function storageKey(a: CityAsset) {
  return 'owf.city.asset.v1.' + JSON.stringify([a.id, a.version, a.digest]);
}
export async function saveCityAssetMeta(
  asset: CityAsset,
  meta: CityAssetMeta,
  storage: Store = localStorage,
) {
  const copy = structuredClone(meta);
  const key = storageKey(asset);
  const fingerprint = await cityAssetFingerprint(asset, copy);
  if (key !== storageKey(asset)) throw Error('素材版本已更新，请重选');
  storage.setItem(key, JSON.stringify({ meta: copy, fingerprint }));
  return fingerprint;
}
export async function loadCityAssetMeta(
  asset: CityAsset,
  storage: Store = localStorage,
): Promise<CityAssetMeta> {
  const key = storageKey(asset),
    raw = storage.getItem(key);
  if (raw === null) return cityAssetMeta(asset);
  if (raw.length > 16384) throw Error('本机入口标注已损坏');
  const value = JSON.parse(raw);
  if (
    !isCityAssetMeta(value?.meta, asset) ||
    (await cityAssetFingerprint(asset, value.meta)) !== value.fingerprint ||
    storage.getItem(key) !== raw
  )
    throw Error('本机标注与素材版本不符，请复核入口');
  return value.meta;
}
