import type { AssetLibraryStore, LibraryVersionRef } from './library';
import { decodeSchematic } from './archivox';
import { cityState, isCityAsset, type CityAsset } from './city-plan';

// Resolve the requested revision exactly once for a reproducible city draft. Never fall back to latest.
export async function readCityAsset(
  store: AssetLibraryStore,
  ref: LibraryVersionRef,
): Promise<CityAsset> {
  const { version: info, entry } = await store.getVersion(ref);
  if (info.platform !== 'java' || info.format !== 'schem')
    throw Error('请选择 Java 版的 Sponge 蓝图（.schem）。');
  if (!info.facade || !info.entrance)
    throw Error('这个版本还没有确认入口。请回素材库复核立面，标记门槛并保存。');
  const bytes = await store.getOriginalBytes(ref);
  if (/^[a-f0-9]{64}$/.test(info.digest) && globalThis.crypto?.subtle) {
    const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
    if (
      Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('') !==
      info.digest
    )
      throw Error('原始蓝图与选定版本不一致，请重新选择。');
  }
  const doc = await decodeSchematic(bytes);
  const { width, height, length } = doc.size;
  if (doc.dataVersion !== 3465) throw Error('目前仅支持 Minecraft Java 1.20.1 的商铺。');
  if (width > 128 || height > 128 || length > 128 || width * height * length > 65536)
    throw Error('商铺过大。每边最多 128 格，包围盒最多 65,536 格。');
  if (!doc.blocks.length) throw Error('这个版本没有可放置的方块。');
  if (info.facade.length !== width * height * length || !/^[0-5]+$/.test(info.facade))
    throw Error('立面标注与蓝图尺寸不一致，请重新复核入口。');
  const root = doc.original;
  const source = root?.Schematic as Record<string, unknown> | undefined;
  const allowed = [
    'Version',
    'DataVersion',
    'Width',
    'Height',
    'Length',
    'Blocks',
    'Offset',
    'Entities',
  ];
  if (
    doc.warnings.length ||
    doc.blocks.some((b) => b.entity) ||
    doc.extraRoot ||
    doc.exportBlocker ||
    !root ||
    !source ||
    Object.keys(root).some((k) => k !== 'Schematic') ||
    Object.keys(source).some((k) => !allowed.includes(k)) ||
    (source.Entities !== undefined &&
      (!Array.isArray(source.Entities) || source.Entities.length > 0)) ||
    Object.keys(source.Blocks as object).some(
      (k) => !['Palette', 'Data', 'BlockEntities'].includes(k),
    )
  )
    throw Error('这个版本含实体、额外数据或无法保真的内容，不能用于城市生成。请另选纯方块蓝图。');
  const palette: string[] = [],
    lookup = new Map<string, number>();
  const blocks: CityAsset['blocks'] = [];
  for (const { x, y, z, state } of doc.blocks) {
    const value = cityState(state);
    let index = lookup.get(value);
    if (index === undefined) {
      index = palette.length;
      lookup.set(value, index);
      palette.push(value);
    }
    blocks.push([x, y, z, index]);
  }
  const latest = await store.getVersion(ref);
  if (
    latest.version.digest !== info.digest ||
    latest.version.facade !== info.facade ||
    JSON.stringify(latest.version.entrance) !== JSON.stringify(info.entrance)
  )
    throw Error('读取期间商铺或入口被修改，请重新选择。');
  const result: CityAsset = {
    id: info.assetId,
    version: info.version,
    digest: info.digest,
    name: entry.name,
    size: [width, height, length],
    entrance: structuredClone(info.entrance),
    palette,
    blocks,
  };
  if (!isCityAsset(result)) throw Error('商铺版号、方块、尺寸或入口超出城市规划范围。');
  return result;
}
