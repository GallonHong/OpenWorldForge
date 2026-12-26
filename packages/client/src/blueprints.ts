import { invoke } from '@tauri-apps/api/core';
import { decodeSchematic, encodeSchematic, type SchematicDocument } from './archivox';
import {
  blockIndex,
  blockState,
  exportBlockEntity,
  importBlockEntity,
  stateParts,
  validatedBlocks,
  nbtCompound,
  writeJavaNbt,
} from './archivox/exchange-common';
import type { SceneBlock } from './archivox/scene';
import type { Brush, VoxelInput, XYZ } from './voxels';

import { decodeExtra, type ExtraFormat } from './archivox/extra';
import { patchExtra } from './blueprint-patch';
type Format = 'schem' | ExtraFormat;
const decode = (format: Format, bytes: Uint8Array) =>
  format === 'schem' ? decodeSchematic(bytes) : decodeExtra(format, bytes);
const MAX_FILE = 16 * 1024 * 1024;
export type BlueprintInfo = {
  format: Format;
  original: Uint8Array;
  version: number;
  dataVersion: number;
  warnings: readonly string[];
  entities: number;
};
export type SchematicEntityWrite = { at: XYZ; nbt_b64: string | null };
export type Delta = {
  palette: Brush[];
  writes: [number, number, number, number][];
  entity_writes?: SchematicEntityWrite[];
};

const MAX_ENTITY_BYTES = 64 * 1024;
const MAX_TOTAL_ENTITY_BYTES = 8 * 1024 * 1024;

function bytesToB64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function b64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function sourceBytes(bytes: Uint8Array) {
  if (new TextDecoder().decode(bytes.subarray(0, 4)) !== 'OWE1') return bytes;
  if (bytes.length < 9) throw new Error('工程头不完整');
  const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
  if (!n || n > MAX_FILE || n + 8 > bytes.length) throw new Error('工程源数据长度无效');
  return bytes.subarray(8, n + 8);
}

function dimensions(doc: SchematicDocument): XYZ {
  const { width, height, length } = doc.size;
  const size: XYZ = [width, height, length];
  if (size.some((n, i) => n > 512 || doc.offset[i]! + n - 1 > 2147483647))
    throw new Error('蓝图每轴最多 512 格，偏移后坐标必须在 32 位范围内');
  return size;
}

// Transport only. A saved project carries its original gzip member and re-decodes on open.
export async function schematicInput(name: string, bytes: Uint8Array): Promise<VoxelInput> {
  const project = /\.owfedit$/i.test(name);
  const member = project ? sourceBytes(bytes) : bytes;
  const tagged = project && new TextDecoder().decode(member.subarray(0, 4)) === 'OWJ1';
  if (tagged && member[4] !== 78 && member[4] !== 76) throw new Error('蓝图类型不受支持');
  const format: Format = tagged
    ? member[4] === 78
      ? 'nbt'
      : 'litematic'
    : /\.litematic$/i.test(name)
      ? 'litematic'
      : /\.nbt$/i.test(name)
        ? 'nbt'
        : 'schem';
  const original = tagged ? member.subarray(5) : member;
  if (!project && format !== 'schem') {
    if (bytes.length + 5 > MAX_FILE) throw new Error('蓝图数据超过限制');
    const taggedBytes = new Uint8Array(bytes.length + 5);
    taggedBytes.set([79, 87, 74, 49, format === 'nbt' ? 78 : 76]);
    taggedBytes.set(bytes, 5);
    bytes = taggedBytes;
  }
  if (
    original.length > MAX_FILE ||
    (format === 'schem' && (original[0] !== 31 || original[1] !== 139 || original[2] !== 8))
  )
    throw new Error('请选择 16 MiB 以内的 Gzip 压缩 Sponge 蓝图');
  const doc = await decode(format, original);
  const size = dimensions(doc);
  const states = validatedBlocks(doc, doc.blocks);
  const palette: Brush[] = [{ id: 'minecraft:air', properties: {} }];
  const ids = new Map<string, number>();
  for (const [key, state] of states) {
    if (palette.length >= 8192) throw new Error('蓝图状态超过 8,192 种');
    ids.set(key, palette.length);
    palette.push({ id: state.name, properties: state.properties });
  }
  const entities: number[] = [];
  const entity_data: Record<string, string> = {};
  let totalEntityBytes = 0;
  const cells = new Uint8Array(size[0] * size[1] * size[2] * 2);
  const view = new DataView(cells.buffer);
  if (doc.coverage) {
    for (let i = 0; i < doc.coverage.length; i++)
      if (!doc.coverage[i]) view.setUint16(i * 2, 65535, true);
  }
  for (const b of doc.blocks) {
    const index = blockIndex([b.x, b.y, b.z], doc.size);
    view.setUint16(index * 2, ids.get(b.state)!, true);
    if (b.entity) {
      if (b.entity.byteLength > MAX_ENTITY_BYTES) {
        throw new Error('单个方块实体超过 64 KiB 限制');
      }
      totalEntityBytes += b.entity.byteLength;
      if (totalEntityBytes > MAX_TOTAL_ENTITY_BYTES) {
        throw new Error('蓝图方块实体总大小超过 8 MiB 限制');
      }
      entities.push(index);
      entity_data[String(index)] = bytesToB64(b.entity);
    }
  }
  const header = new TextEncoder().encode(
    JSON.stringify({
      format,
      data_version: doc.dataVersion,
      size,
      offset: doc.offset,
      palette,
      entities,
      entity_data,
    }),
  );
  if (header.length > 4 * 1024 * 1024) throw new Error('蓝图元数据超过 4 MiB');
  const data = new Uint8Array(8 + header.length + cells.length + bytes.length);
  data.set([79, 87, 83, 49]);
  new DataView(data.buffer).setUint32(4, header.length, true);
  data.set(header, 8);
  data.set(cells, 8 + header.length);
  data.set(bytes, 8 + header.length + cells.length);
  return {
    name,
    bytes: data,
    blueprint: {
      format,
      original,
      entities: entities.length,
      version: doc.sourceSpongeVersion ?? doc.containerVersion ?? 0,
      dataVersion: doc.dataVersion,
      warnings: doc.exportBlocker ? [doc.exportBlocker, ...doc.warnings] : doc.warnings,
    },
  };
}

function checkedState(brush: Brush) {
  const props: Record<string, string> = Object.create(null);
  for (const [key, value] of Object.entries(brush.properties ?? {})) {
    if (typeof value !== 'string') throw new Error('当前方块属性不是 Java 字符串，未写入蓝图');
    props[key] = value;
  }
  const state = blockState(brush.id, props);
  stateParts(state);
  return state;
}
// Compare on-wire NBT types. A legacy upgrade may expose a byte array as
// Uint8Array while the NBT reader returns Int8Array for the very same bytes.
async function retainedMetadata(document: SchematicDocument) {
  const root = { ...document.original };
  const schematic = { ...nbtCompound(root.Schematic, 'Schematic') };
  const extra =
    schematic.Blocks === undefined ? {} : { ...nbtCompound(schematic.Blocks, 'Blocks') };
  for (const k of ['Palette', 'Data', 'BlockEntities']) delete extra[k];
  for (const k of ['Version', 'DataVersion', 'Width', 'Height', 'Length', 'Offset', 'Blocks'])
    delete schematic[k];
  return writeJavaNbt({ ...root, Schematic: { ...schematic, Blocks: extra } }, true);
}
async function verify(doc: SchematicDocument, blocks: SceneBlock[], read: SchematicDocument) {
  if (
    doc.dataVersion !== read.dataVersion ||
    read.offset.some((n, i) => n !== doc.offset[i]) ||
    dimensions(read).some((n, i) => n !== dimensions(doc)[i]) ||
    blocks.length !== read.blocks.length
  )
    throw new Error('蓝图回读的范围、方块数或版本不一致');
  if (doc.coverage) {
    if (
      !read.coverage ||
      doc.coverage.length !== read.coverage.length ||
      doc.coverage.some((v, i) => v !== read.coverage![i]) ||
      JSON.stringify(doc.regions) !== JSON.stringify(read.regions)
    )
      throw new Error('蓝图有效区域不一致');
  } else {
    const before = await retainedMetadata(doc);
    const after = await retainedMetadata(read);
    if (before.length !== after.length || before.some((v, i) => v !== after[i]))
      throw new Error('蓝图额外数据回读不一致，已停止导出');
  }
  const positions = new Map<number, SceneBlock>();
  for (const b of blocks) positions.set(blockIndex([b.x, b.y, b.z], doc.size), b);
  for (const b of read.blocks) {
    const index = blockIndex([b.x, b.y, b.z], doc.size);
    const expected = positions.get(index);
    if (
      !expected ||
      expected.state !== b.state ||
      expected.entity?.length !== b.entity?.length ||
      expected.entity?.some((v, i) => v !== b.entity?.[i])
    )
      throw new Error('蓝图回读失败，检查位置 ' + [b.x, b.y, b.z].join(', '));
    positions.delete(index);
  }
  if (positions.size) throw new Error('回读缺少方块');
}
export async function applySchematicDelta(
  source: Uint8Array,
  delta: Delta,
  format: Format = 'schem',
) {
  const rawEntityWrites = delta.entity_writes ?? [];
  if (delta.writes.length > 65536 || delta.palette.length > 8192 || rawEntityWrites.length > 65536)
    throw new Error('蓝图变化超出预算');
  const doc = await decode(format, source);
  dimensions(doc);
  if (!delta.writes.length && !rawEntityWrites.length) return source;
  if (doc.warnings.some((w) => w.includes('未导出群系')))
    throw new Error('旧蓝图群系缺失调色板，升级格式会丢失数据。请另存工程。');
  const palette = delta.palette.map(checkedState);
  const changes = new Map<number, SceneBlock>();
  for (const [x, y, z, id] of delta.writes) {
    const local: XYZ = [x - doc.offset[0], y - doc.offset[1], z - doc.offset[2]];
    const index = blockIndex(local, doc.size);
    if (doc.coverage && !doc.coverage[index]) throw new Error('不可写入蓝图缺省格或区域间隙');
    const state = palette[id];
    if (!state || changes.has(index)) throw new Error('无效或重复的蓝图变化');
    changes.set(index, { x: local[0], y: local[1], z: local[2], state });
  }
  const entityChanges = new Map<number, Uint8Array | null>();
  for (const item of rawEntityWrites) {
    const local: XYZ = [
      item.at[0] - doc.offset[0],
      item.at[1] - doc.offset[1],
      item.at[2] - doc.offset[2],
    ];
    const index = blockIndex(local, doc.size);
    if (doc.coverage && !doc.coverage[index]) throw new Error('不可写入蓝图缺省格或区域间隙');
    if (entityChanges.has(index)) throw new Error('重复的方块实体变化');
    if (item.nbt_b64 === null) {
      entityChanges.set(index, null);
    } else {
      const raw = b64ToBytes(item.nbt_b64);
      if (raw.byteLength > MAX_ENTITY_BYTES) throw new Error('单个方块实体超过 64 KiB 限制');
      // Normalize Pos to format-local coordinate so all Java formats and verify() agree.
      const exported = await exportBlockEntity(raw, local);
      const normalized = await importBlockEntity(exported, local);
      entityChanges.set(index, normalized);
    }
  }
  const existingByIndex = new Map<number, SceneBlock>();
  const blocks: SceneBlock[] = [];
  for (const b of doc.blocks) {
    const idx = blockIndex([b.x, b.y, b.z], doc.size);
    existingByIndex.set(idx, b);
    const hasBlockEdit = changes.has(idx);
    const hasEntityEdit = entityChanges.has(idx);
    if (!hasBlockEdit && !hasEntityEdit) {
      blocks.push(b);
      continue;
    }
    if (hasBlockEdit && !hasEntityEdit && (b.entity || b.state === 'minecraft:structure_void')) {
      throw new Error('无法覆盖方块实体或结构空位');
    }
    if (!hasBlockEdit && hasEntityEdit) {
      const nextEntity = entityChanges.get(idx);
      blocks.push(
        nextEntity ? { ...b, entity: nextEntity } : { x: b.x, y: b.y, z: b.z, state: b.state },
      );
    }
  }
  for (const [idx, block] of changes) {
    const nextEntity = entityChanges.has(idx) ? entityChanges.get(idx) : undefined;
    if (block.state !== 'minecraft:air') {
      blocks.push(nextEntity ? { ...block, entity: nextEntity } : block);
    } else if (nextEntity) {
      throw new Error('空气方块不能包含方块实体');
    }
  }
  for (const [idx, nextEntity] of entityChanges) {
    if (nextEntity && !changes.has(idx) && !existingByIndex.has(idx)) {
      throw new Error('不能在缺省或空气格上单独写入方块实体');
    }
  }
  const output =
    format === 'schem'
      ? await encodeSchematic(doc, blocks)
      : await patchExtra(format, doc, blocks, changes, source[0] === 10, entityChanges);
  if (output.length > MAX_FILE) throw new Error('导出蓝图超过 16 MiB');
  await verify(doc, blocks, await decode(format, output));
  return output;
}
export async function exportSchematic(
  token: number,
  info: BlueprintInfo,
): Promise<[string, number]> {
  const delta = await invoke<Delta>('schematic_delta', { token });
  const output = await applySchematicDelta(info.original, delta, info.format);
  const path = await saveVerifiedSchematic(token, output);
  return [path, delta.writes.length + (delta.entity_writes?.length ?? 0)];
}

export async function saveVerifiedSchematic(token: number, output: Uint8Array) {
  if (output.length > MAX_FILE) throw new Error('导出蓝图超过 16 MiB');
  const data = new Uint8Array(output.length + 8);
  new DataView(data.buffer).setBigUint64(0, BigInt(token), true);
  data.set(output, 8);
  return invoke<string>('save_schematic', data);
}
