import { createSchematic, decodeSchematic, encodeSchematic } from '../archivox';
import {
  AIR,
  JAVA_1201_DATA_VERSION,
  blockIndex,
  blockPosition,
  blockState,
  checkExchangeSize,
  checkSignedVector,
  nbtCompound,
  sceneBlock,
  sizeVector,
  stateParts,
} from '../archivox/exchange-common';
import type { SceneBlock } from '../archivox/scene';
import type { XYZ } from '../voxels';

/** The Rust export preflight owns Java property domains and excludes entity-bearing source cells. */
export interface JavaStructurePlan {
  min: XYZ;
  size: XYZ;
  dataVersion: number;
  palette: string[];
  /** [x + sizeX * (z + sizeZ * y), palette index]. Omitted indices are explicit air. */
  cells: [number, number][];
}

export async function encodeVerifiedSchematic(plan: JavaStructurePlan): Promise<Uint8Array> {
  if (
    Object.keys(plan).some(
      (key) => !['min', 'size', 'dataVersion', 'palette', 'cells'].includes(key),
    )
  )
    throw new Error('结构计划包含实体或未支持的附加数据');
  if (plan.dataVersion !== JAVA_1201_DATA_VERSION) throw new Error('仅验证 Java 1.20.1 结构副本');
  if (
    !Array.isArray(plan.min) ||
    plan.min.length !== 3 ||
    !Array.isArray(plan.size) ||
    plan.size.length !== 3 ||
    plan.size.some((n) => !Number.isInteger(n) || n < 1 || n > 512)
  )
    throw new Error('结构需提供三轴最小角和尺寸，每轴限 1 至 512 格');
  const [width, height, length] = plan.size;
  const size = { width, height, length };
  const volume = checkExchangeSize(size);
  const offset: XYZ = [...plan.min];
  checkSignedVector(offset);
  checkSignedVector([offset[0] + width - 1, offset[1] + height - 1, offset[2] + length - 1]);
  const doc = { ...createSchematic(size, plan.dataVersion), offset };

  // Match the desktop schematicInput palette budget. Preserve the supplied strings exactly.
  if (!Array.isArray(plan.palette) || plan.palette[0] !== AIR || plan.palette.length > 8192)
    throw new Error('结构调色板首项必须为空气，最多 8,192 种状态');
  const palette = [...plan.palette];
  const seen = new Set<string>();
  for (const state of palette) {
    const { name, properties } = stateParts(state);
    if (
      blockState(name, properties) !== state ||
      seen.has(state) ||
      (name === AIR && state !== AIR) ||
      name === 'minecraft:cave_air' ||
      name === 'minecraft:void_air' ||
      name === 'minecraft:structure_void'
    )
      throw new Error('调色板状态重复、非规范或包含未指定格');
    seen.add(state);
  }
  if (!Array.isArray(plan.cells) || plan.cells.length > volume)
    throw new Error('结构方块数超出范围');
  const expected = new Uint16Array(volume);
  const blocks: SceneBlock[] = [];
  for (const cell of plan.cells) {
    if (!Array.isArray(cell) || cell.length !== 2)
      throw new Error('结构方块仅接受位置和调色板编号');
    const [index, id] = cell;
    if (!Number.isInteger(index) || index < 0 || index >= volume || expected[index] !== 0)
      throw new Error(`结构格 ${index} 越界或重复`);
    if (!Number.isInteger(id) || id <= 0 || id >= palette.length)
      throw new Error(`结构格 ${index} 必须引用有效非空气状态`);
    expected[index] = id;
    blocks.push(sceneBlock(blockPosition(index, size), palette[id]!));
  }
  const bytes = await encodeSchematic(doc, blocks);
  blocks.length = 0;
  const read = await decodeSchematic(bytes);
  if (
    read.sourceSpongeVersion !== 3 ||
    read.dataVersion !== doc.dataVersion ||
    sizeVector(read.size).some((n, i) => n !== sizeVector(size)[i]) ||
    read.offset.some((n, i) => n !== offset[i])
  )
    throw new Error('结构回读版本、尺寸或最小角不一致');
  const root = nbtCompound(read.original?.Schematic, 'Schematic');
  const container = nbtCompound(root.Blocks, 'Blocks');
  for (const entities of [root.Entities, container.BlockEntities]) {
    if (entities !== undefined && (!Array.isArray(entities) || entities.length))
      throw new Error('结构回读包含实体');
  }
  // Archivox expands every Sponge VarInt but elides air in the scene list. Consume
  // each expected non-air cell exactly once; all remaining indices must be air.
  for (const block of read.blocks) {
    const index = blockIndex([block.x, block.y, block.z], size);
    const id = expected[index]!;
    if (!id || block.entity !== undefined || block.state !== palette[id])
      throw new Error(`结构回读格 ${index} 状态不一致`);
    expected[index] = 0;
  }
  const missing = expected.findIndex((id) => id !== 0);
  if (missing !== -1) throw new Error(`结构回读缺少格 ${missing}`);
  return bytes;
}
