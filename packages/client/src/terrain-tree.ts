import { decodeSchematic } from './archivox';
import { cityState } from './city-plan';
import type { AssetLibraryStore, LibraryVersionRef } from './library';
import type { TreeAsset } from './terrain';
import { digest } from './world-browser/source';

// A local, immutable, bounded snapshot ensures that a saved forest can replay
// even if the asset is removed or receives a different version later.
export async function treeSnapshot(
  library: AssetLibraryStore,
  ref: LibraryVersionRef,
): Promise<TreeAsset> {
  const { entry, version } = await library.getVersion(ref);
  if (version.format !== 'schem' || version.platform !== 'java')
    throw Error('请选择 Java Sponge 树木蓝图');
  const bytes = await library.getOriginalBytes(ref);
  if (/^[a-f0-9]{64}$/.test(version.digest) && (await digest(bytes)) !== version.digest)
    throw Error('树木蓝图内容已变化');
  const doc = await decodeSchematic(bytes);
  if (doc.warnings.length || doc.exportBlocker || doc.extraRoot || doc.blocks.some((b) => b.entity))
    throw Error('树木含无法保留的数据');
  const cells = doc.blocks.filter(
    (b) => b.state !== 'minecraft:structure_void' && b.state !== 'minecraft:air',
  );
  if (cells.length < 2 || cells.length > 512) throw Error('树木需要 2 至 512 个方块');
  const y = Math.min(...cells.map((p) => p.y));
  const roots = cells.filter((b) => b.y === y);
  if (roots.length !== 1 || !/^minecraft:[a-z_]+_(?:log|wood)(?:\[|$)/.test(roots[0]!.state))
    throw Error('请选用底部为单根原木的树木蓝图');
  const root = roots[0]!;
  const tree: TreeAsset = {
    name: entry.name.slice(0, 96),
    assetId: entry.assetId,
    version: version.version,
    digest: version.digest,
    palette: [],
    blocks: [],
  };
  for (const p of cells) {
    const state = cityState(p.state);
    if (!/^minecraft:[a-z_]+_(?:log|wood|leaves)(?:\[|$)/.test(state))
      throw Error('只允许原木、木块和树叶');
    let index = tree.palette.indexOf(state);
    if (index < 0) {
      index = tree.palette.length;
      tree.palette.push(state);
    }
    const dx = p.x - root.x,
      dz = p.z - root.z;
    if (Math.abs(dx) > 7 || Math.abs(dz) > 7 || p.y - y > 23)
      throw Error('树木最大冠幅 15 格，高 24 格');
    tree.blocks.push([dx, p.y - y, dz, index]);
  }
  return tree;
}
