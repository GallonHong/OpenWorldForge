import type {
  DistrictReport,
  StreetShop,
  StreetRequest,
  ShopRef,
  ShopTemplate,
  StoreKind,
} from './district';
import type { AssetLibraryStore } from './library';
import type { EditStatus, XYZ } from './voxels';
import { crop, encodePart, extractSelection, sourceBlocks } from './extraction';
import { decodeSchematic } from './archivox';
import { cityState } from './city-plan';
import { digest } from './world-browser/source';

export interface StreetPreset {
  entrances?: boolean;
  layout?: 'block' | 'market';
  preserveTrees?: boolean;
  lampSpacing?: number;
  schema: 1;
  name: string;
  style: StreetRequest['style'];
  width: StreetRequest['width'];
  paving: DistrictReport['preset'];
  shops: { kind: StoreKind; source?: ShopRef }[];
}
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
const key = 'owf.street-presets.v1';
function valid(value: StreetPreset) {
  return (
    value?.schema === 1 &&
    (value.entrances === undefined || typeof value.entrances === 'boolean') &&
    (value.layout === undefined || value.layout === 'block' || value.layout === 'market') &&
    (value.preserveTrees === undefined || typeof value.preserveTrees === 'boolean') &&
    (value.lampSpacing === undefined ||
      value.lampSpacing === 0 ||
      (Number.isInteger(value.lampSpacing) && value.lampSpacing >= 4 && value.lampSpacing <= 32)) &&
    typeof value.name === 'string' &&
    value.name.trim().length > 0 &&
    value.name.length <= 48 &&
    ['oldTown', 'hillside', 'waterfront', 'grid'].includes(value.style) &&
    [1, 3, 5].includes(value.width) &&
    ['modern', 'victorian_harbor'].includes(value.paving) &&
    Array.isArray(value.shops) &&
    value.shops.length <= 4 &&
    value.shops.every((s) => {
      if (!s || !['tavern', 'fishMarket', 'lookout', 'bakery'].includes(s.kind)) return false;
      const r = s.source;
      return (
        r === undefined ||
        (!!r &&
          typeof r.assetId === 'string' &&
          /^[\w-]{1,128}$/.test(r.assetId) &&
          Number.isSafeInteger(r.version) &&
          r.version >= 1 &&
          typeof r.digest === 'string' &&
          /^[\w-]{1,128}$/.test(r.digest) &&
          Array.isArray(r.door) &&
          r.door.length === 3 &&
          r.door.every((n) => Number.isInteger(n) && n >= 0 && n <= 64) &&
          Array.isArray(r.toward) &&
          r.toward.length === 2 &&
          r.toward.every(Number.isInteger) &&
          Math.abs(r.toward[0]) + Math.abs(r.toward[1]) === 1)
      );
    })
  );
}
export function streetPresets(storage: StorageLike = localStorage): StreetPreset[] {
  const raw = storage.getItem(key);
  if (!raw) return [];
  if (raw.length > 150000) throw Error('街道预设记录超过预算');
  const items = JSON.parse(raw);
  if (!Array.isArray(items) || items.length > 64 || !items.every(valid))
    throw Error('本地街道预设损坏，未覆盖原记录');
  return items;
}
async function capture(edit: EditStatus, shop: StreetShop, read: typeof extractSelection) {
  const members = edit.groups?.find((g) => g.id === shop.group)?.cells;
  if (!members?.length || members.length > 2048) throw Error('店铺成员缺失或超过 2048 格');
  const lo: XYZ = [...members[0]!],
    hi: XYZ = [...lo];
  for (const p of members)
    for (const i of [0, 1, 2] as const) {
      lo[i] = Math.min(lo[i], p[i]);
      hi[i] = Math.max(hi[i], p[i]);
    }
  const requested = new Set(members.map((p) => p.join(',')));
  if (requested.size !== members.length || !requested.has(shop.door.join(',')))
    throw Error('门槛缺失或组内成员重复');
  const snapshot = await read(
    edit.token,
    edit.revision,
    { activeBoxId: 1, ops: [{ id: 1, min: lo, max: hi, nonAirOnly: false, mode: 'replace' }] },
    '街道商铺',
  );
  const group = sourceBlocks(snapshot).filter((b) => requested.has(b.at.join(',')));
  if (group.length !== members.length || snapshot.source.platform !== 'java')
    throw Error('请加载完整 Java 商铺后再保存');
  const part = crop(snapshot, group, false, true);
  if (part.entities.length) throw Error('此商铺含方块实体，当前街道预设无法无损复用，请取消勾选');
  const door = shop.door.map((n, i) => n - part.min[i]!) as XYZ;
  // The independent asset has a local origin. Neither a world path nor
  // source-world coordinates are needed by a preset in another project.
  const { bytes } = await encodePart(snapshot, { ...part, min: [0, 0, 0] });
  return { bytes, door };
}
export async function saveStreetPreset(
  library: AssetLibraryStore,
  edit: EditStatus,
  title: string,
  selected: ReadonlySet<number>,
  storage: StorageLike = localStorage,
  read = extractSelection,
) {
  const report = edit.district;
  const street = report?.street;
  if (!street || edit.pending) throw Error('请先应用街道并退出候选预览');
  const name = title.trim();
  if (!name || name.length > 48) throw Error('请填写 1 至 48 个字符的预设名');
  const all = streetPresets(storage);
  if (all.length >= 64 || all.some((s) => s.name === name))
    throw Error('预设已存在或已达 64 个，请另取名称或整理预设');
  const selectedNow = new Set(selected);
  if ([...selectedNow].some((id) => !street.shops.some((s) => s.group === id && s.edited)))
    throw Error('手改店铺已变化，请重新勾选');
  const captures = await Promise.all(
    street.shops.map((s) => (selectedNow.has(s.group) ? capture(edit, s, read) : undefined)),
  );
  const recipe: StreetPreset = {
    entrances: street.entrances,
    lampSpacing: street.lampSpacing,
    layout: street.zone?.layout,
    preserveTrees: street.preserveTrees,
    schema: 1,
    name,
    paving: report.preset,
    width: street.width,
    style: street.style,
    shops: [],
  };
  const batch = 'street-' + crypto.randomUUID();
  try {
    for (const [i, shop] of street.shops.entries()) {
      const copy = captures[i];
      let source = shop.source;
      if (copy) {
        const ref = await library.storeExtracted(batch, batch + '-' + i, {
          name: 'shop-' + (i + 1) + '.schem',
          displayName: name + ' · 店铺 ' + (i + 1),
          bytes: copy.bytes,
          tags: ['街道预设', '商铺'],
        });
        const { version } = await library.getVersion(ref);
        source = { ...ref, digest: version.digest, door: copy.door, toward: shop.toward };
      }
      recipe.shops.push({ kind: shop.kind, ...(source ? { source } : {}) });
    }
    if (!valid(recipe)) throw Error('预设中的商铺记录无效');
    const latest = streetPresets(storage);
    if (latest.length >= 64 || latest.some((s) => s.name === name))
      throw Error('预设目录已变化，请重新命名');
    storage.setItem(key, JSON.stringify([recipe, ...latest]));
    return recipe;
  } catch (error) {
    if (selectedNow.size) await library.undoExtraction(batch);
    throw error;
  }
}
async function resolve(library: AssetLibraryStore, source: ShopRef): Promise<ShopTemplate> {
  const { version } = await library.getVersion(source);
  if (version.digest !== source.digest || version.platform !== 'java' || version.format !== 'schem')
    throw Error('素材版本或平台已变化');
  const bytes = await library.getOriginalBytes(source);
  if (/^[a-f0-9]{64}$/.test(source.digest) && (await digest(bytes)) !== source.digest)
    throw Error('素材字节与固定版本不一致');
  const doc = await decodeSchematic(bytes);
  if (doc.warnings.length || doc.exportBlocker || doc.extraRoot || doc.blocks.some((b) => b.entity))
    throw Error('商铺包含无法保留的数据');
  const result: ShopTemplate = { source, palette: [], blocks: [] };
  for (const b of doc.blocks) {
    if (b.state === 'minecraft:structure_void' || b.state === 'minecraft:air') continue;
    const state = cityState(b.state);
    let idx = result.palette.indexOf(state);
    if (idx < 0) {
      idx = result.palette.length;
      result.palette.push(state);
    }
    result.blocks.push([b.x, b.y, b.z, idx]);
    if (result.blocks.length > 2048 || result.palette.length > 512) throw Error('单个商铺超出预算');
  }
  if (!result.blocks.length) throw Error('商铺没有可放置方块');
  return result;
}
export async function loadStreetPreset(
  library: AssetLibraryStore,
  recipe: StreetPreset,
  path: StreetRequest['path'],
): Promise<StreetRequest> {
  if (!valid(recipe)) throw Error('街道预设无效');
  const templates = await Promise.all(
    recipe.shops.map((s) => (s.source ? resolve(library, s.source) : null)),
  );
  return {
    width: recipe.width,
    entrances: recipe.entrances,
    lampSpacing: recipe.lampSpacing,
    preserveTrees: recipe.preserveTrees,
    zone: recipe.layout ? { layout: recipe.layout, outline: [] } : undefined,
    style: recipe.style,
    path,
    locked: [],
    shops: recipe.shops.map((s) => s.kind),
    templates,
  };
}
