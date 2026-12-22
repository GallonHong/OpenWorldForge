// Archivox 2.0.2 (d3df54cf), Copyright 2026 ariamather. Apache-2.0.
// Modified by OpenWorldForge: isolated local imports under ../, removed java-catalog.ts dependency,
// preserved syntax-validated block states verbatim, added strict TS checks and Prettier formatting.
// See THIRD_PARTY.md and apps/desktop/public/licenses/ for provenance and notices.
import type { SceneBlock } from '../scene';
import {
  AIR,
  blockIndex,
  checkExchangeSize,
  customNamespaceWarning,
  importBlockEntity,
  nbtCompound,
  nbtInt,
  nbtList,
  nbtListVector,
  paletteState,
  readJavaNbt,
  sceneBlock,
  sizeOf,
} from '../exchange-common';
import type { SchematicDocument } from '../index';

const MAX_STRUCTURE_NBT_ENTRIES = 1_000_000;

/** Vanilla structure block / structure template, with one selected palette. */
export async function decodeJavaStructure(bytes: Uint8Array): Promise<SchematicDocument> {
  const root = await readJavaNbt(bytes, false, MAX_STRUCTURE_NBT_ENTRIES);
  const size = sizeOf(nbtListVector(root.size, 'size'));
  const volume = checkExchangeSize(size);
  const warnings: string[] = [];
  let paletteTag = root.palette;
  if (root.palettes !== undefined) {
    const alternatives = nbtList(root.palettes, 'palettes');
    if (paletteTag !== undefined || alternatives.length === 0) {
      throw new Error('Java 结构模板的调色板无效。');
    }
    paletteTag = alternatives[0] as typeof root.palette;
    if (alternatives.length > 1) {
      warnings.push(`采用第一组调色板，其他 ${alternatives.length - 1} 组随机变体未导入。`);
    }
  }
  if (root.entities !== undefined) {
    const count = nbtList(root.entities, 'entities').length;
    if (count) warnings.push(`未导入 ${count} 个普通实体。`);
  }
  const dataVersion = root.DataVersion === undefined ? -1 : nbtInt(root.DataVersion, 'DataVersion');
  if (dataVersion < 0) warnings.push('结构文件未声明 Java 数据版本，保留源方块状态。');
  const palette = nbtList(paletteTag, 'palette').map(paletteState);
  const clauses = nbtList(root.blocks, 'blocks');
  if (clauses.length > volume) throw new Error('结构的方块条数超过包围盒体积。');
  const seen = new Set<number>();
  const blocks: SceneBlock[] = [];
  for (const item of clauses) {
    const block = nbtCompound(item, 'blocks entry');
    const position = nbtListVector(block.pos, 'pos');
    const index = blockIndex(position, size);
    if (seen.has(index)) throw new Error(`结构文件中的方块位置重复 (${position.join(', ')})。`);
    seen.add(index);
    const paletteIndex = nbtInt(block.state, 'state');
    const state = palette[paletteIndex];
    if (state === undefined) throw new Error(`结构模板引用不存在的调色板编号 ${paletteIndex}。`);
    if (state === AIR) {
      if (block.nbt !== undefined) throw new Error('结构模板把方块实体放在空气格。');
      continue;
    }
    const entity =
      block.nbt === undefined ? undefined : await importBlockEntity(block.nbt, position);
    blocks.push(sceneBlock(position, state, entity));
  }
  if (clauses.length < volume) {
    warnings.push(`模板中缺省的 ${volume - clauses.length} 格在工作室显示为空。`);
  }
  customNamespaceWarning(blocks, warnings);
  return { size, offset: [0, 0, 0], dataVersion, blocks, warnings };
}
