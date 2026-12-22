import { Int32 } from 'nbtify';
import type { SchematicDocument } from './archivox';
import type { SceneBlock } from './archivox/scene';
import { encodeExtra, type ExtraFormat } from './archivox/extra';
import {
  blockIndex,
  nbtCompound,
  nbtList,
  nbtListVector,
  paletteState,
  paletteTag,
  readJavaNbt,
  writeJavaNbt,
} from './archivox/exchange-common';

// The document is freshly decoded for this export. Patch only its owned fields.
// Rebuilding a sparse Java template from its bounding box would turn holes into air.
export async function patchExtra(
  format: ExtraFormat,
  doc: SchematicDocument,
  blocks: SceneBlock[],
  changes: Map<number, SceneBlock>,
  raw: boolean,
) {
  const root = doc.extraRoot;
  if (!root) throw new Error('缺少原始蓝图数据');
  if (doc.exportBlocker) throw new Error(doc.exportBlocker);
  if (format === 'nbt') {
    const palette = nbtList(root.palette, 'palette');
    const ids = new Map<string, number | null>();
    for (const [i, tag] of palette.entries()) {
      const state = paletteState(tag);
      ids.set(state, ids.has(state) ? null : i);
    }
    let applied = 0;
    for (const item of nbtList(root.blocks, 'blocks')) {
      const entry = nbtCompound(item, 'block');
      const key = blockIndex(nbtListVector(entry.pos, 'pos'), doc.size);
      const edit = changes.get(key);
      if (!edit) continue;
      let id = ids.get(edit.state);
      if (id === null) throw new Error('目标状态的 Java 调色板记录不唯一');
      if (id === undefined) {
        id = palette.length;
        palette.push(paletteTag(edit.state));
        ids.set(edit.state, id);
      }
      entry.state = new Int32(id);
      applied++;
    }
    if (applied !== changes.size) throw new Error('不能写入模板缺省格');
    return writeJavaNbt(root, raw, 1_000_000);
  }
  // Reuse Archivox for signed region coordinates and bit packing. Retain the source
  // container, tile entities, timestamps, author, ordinary entities and extensions.
  const encoded = await encodeExtra(format, doc, blocks, {
    litematicaVersion: doc.containerVersion,
  });
  const regenerated = await readJavaNbt(encoded.bytes);
  const source = nbtCompound(root.Regions, 'Regions');
  const next = nbtCompound(regenerated.Regions, 'Regions');
  const names = Object.keys(source);
  if (names.length !== Object.keys(next).length || names.some((n) => !Object.hasOwn(next, n)))
    throw new Error('Litematica 区域归属发生变化，已停止导出');
  for (const name of names) {
    const region = nbtCompound(source[name], name),
      replacement = nbtCompound(next[name], name);
    region.BlockStatePalette = replacement.BlockStatePalette!;
    region.BlockStates = replacement.BlockStates!;
  }
  if (root.Metadata !== undefined) {
    const meta = nbtCompound(root.Metadata, 'Metadata');
    meta.TotalBlocks = nbtCompound(regenerated.Metadata, 'Metadata').TotalBlocks!;
  }
  return writeJavaNbt(root);
}
