import { Int32 } from 'nbtify';
import type { SchematicDocument } from './archivox';
import type { SceneBlock } from './archivox/scene';
import { encodeExtra, type ExtraFormat } from './archivox/extra';
import {
  blockIndex,
  exportBlockEntity,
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
  entityChanges: Map<number, Uint8Array | null> = new Map(),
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
    let appliedBlocks = 0;
    let appliedEntities = 0;
    for (const item of nbtList(root.blocks, 'blocks')) {
      const entry = nbtCompound(item, 'block');
      const pos = nbtListVector(entry.pos, 'pos');
      const key = blockIndex(pos, doc.size);
      const edit = changes.get(key);
      if (edit) {
        let id = ids.get(edit.state);
        if (id === null) throw new Error('目标状态的 Java 调色板记录不唯一');
        if (id === undefined) {
          id = palette.length;
          palette.push(paletteTag(edit.state));
          ids.set(edit.state, id);
        }
        entry.state = new Int32(id);
        appliedBlocks++;
      }
      if (entityChanges.has(key)) {
        const nextEntity = entityChanges.get(key);
        if (nextEntity === null || nextEntity === undefined) {
          delete entry.nbt;
        } else {
          // Match java-structure.ts:210: saveWithId-style payload without x/y/z.
          const { x: _x, y: _y, z: _z, ...nbt } = await exportBlockEntity(nextEntity, pos);
          entry.nbt = nbt;
        }
        appliedEntities++;
      }
    }
    if (appliedBlocks !== changes.size || appliedEntities !== entityChanges.size) {
      throw new Error('不能写入模板缺省格');
    }
    return writeJavaNbt(root, raw, 1_000_000);
  }
  // Reuse Archivox for signed region coordinates, bit packing, and TileEntities.
  // Retain the source container, timestamps, author, ordinary entities and extensions.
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
    if (entityChanges.size > 0 && replacement.TileEntities !== undefined) {
      region.TileEntities = replacement.TileEntities;
    }
  }
  if (root.Metadata !== undefined) {
    const meta = nbtCompound(root.Metadata, 'Metadata');
    meta.TotalBlocks = nbtCompound(regenerated.Metadata, 'Metadata').TotalBlocks!;
  }
  return writeJavaNbt(root);
}
