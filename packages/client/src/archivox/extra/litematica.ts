// Archivox 2.0.2 (d3df54cf), Copyright 2026 ariamather. Apache-2.0.
// Modified by OpenWorldForge: isolated local imports under ../, reused LitematicaRegion from ../scene,
// removed java-catalog.ts dependency, added strict TS checks and Prettier formatting.
// See THIRD_PARTY.md and apps/desktop/public/licenses/ for provenance and notices.
import type { CompoundTag } from 'nbtify';
import type { LitematicaRegion, SceneBlock } from '../scene';
import {
  AIR,
  blockIndex,
  blockPosition,
  checkExchangeSize,
  checkSignedVector,
  customNamespaceWarning,
  importBlockEntity,
  MAX_EXCHANGE_CELLS,
  nbtCompound,
  nbtInt,
  nbtList,
  nbtVector,
  paletteState,
  readJavaNbt,
  sceneBlock,
  sizeOf,
  type Vector,
} from '../exchange-common';
import type { SchematicDocument, SchematicSize } from '../index';

const STRUCTURE_VOID = 'minecraft:structure_void';
const MAX_REGIONS = 1_024;

interface Geometry {
  readonly min: Vector;
  readonly max: Vector;
  readonly size: SchematicSize;
  readonly volume: number;
}

function translate([x, y, z]: Vector, [dx, dy, dz]: Vector): Vector {
  return [x + dx, y + dy, z + dz];
}

function normalize([x, y, z]: Vector, [dx, dy, dz]: Vector): Vector {
  return [x - dx, y - dy, z - dz];
}

function regionGeometry(region: LitematicaRegion): Geometry {
  const {
    position: [x, y, z],
    size: [w, h, l],
  } = region;
  const end: Vector = [x + w - Math.sign(w), y + h - Math.sign(h), z + l - Math.sign(l)];
  checkSignedVector(end);
  const min: Vector = [Math.min(x, end[0]), Math.min(y, end[1]), Math.min(z, end[2])];
  const max: Vector = [Math.max(x, end[0]), Math.max(y, end[1]), Math.max(z, end[2])];
  const size = sizeOf([Math.abs(w), Math.abs(h), Math.abs(l)]);
  return { min, max, size, volume: checkExchangeSize(size) };
}

function boundsOf(geometries: readonly Geometry[]) {
  const min: Vector = [
    Math.min(...geometries.map((region) => region.min[0])),
    Math.min(...geometries.map((region) => region.min[1])),
    Math.min(...geometries.map((region) => region.min[2])),
  ];
  const max: Vector = [
    Math.max(...geometries.map((region) => region.max[0])),
    Math.max(...geometries.map((region) => region.max[1])),
    Math.max(...geometries.map((region) => region.max[2])),
  ];
  const size = sizeOf(translate(normalize(max, min), [1, 1, 1]));
  return { min, max, size, volume: checkExchangeSize(size) };
}

function cellBits(size: number) {
  return Math.max(2, Math.ceil(Math.log2(size)));
}

function* unpackStates(words: BigInt64Array, palette: string[], volume: number) {
  const bits = cellBits(palette.length);
  const mask = (1n << BigInt(bits)) - 1n;
  if (words.length !== Math.ceil((bits * volume) / 64)) {
    throw new Error('Litematica BlockStates 的长度与尺寸或调色板不符。');
  }
  for (let index = 0; index < volume; index++) {
    const bit = index * bits;
    const word = Math.floor(bit / 64);
    const offset = bit % 64;
    let value = BigInt.asUintN(64, words[word]!) >> BigInt(offset);
    if (offset + bits > 64) value |= words[word + 1]! << BigInt(64 - offset);
    const state = palette[Number(value & mask)];
    if (state === undefined) throw new Error('Litematica 格子引用了不存在的调色板编号。');
    yield state;
  }
}

export async function decodeLitematica(bytes: Uint8Array): Promise<SchematicDocument> {
  const root = await readJavaNbt(bytes);
  const version = nbtInt(root.Version, 'Version');
  if (version < 4 || version > 7) {
    throw new Error(`Litematica v${version} 超出已实现的格式范围（v4–v7）。`);
  }
  const dataVersion =
    root.MinecraftDataVersion === undefined
      ? -1
      : nbtInt(root.MinecraftDataVersion, 'MinecraftDataVersion');
  const metadata = root.Metadata === undefined ? undefined : nbtCompound(root.Metadata, 'Metadata');
  const title = typeof metadata?.Name === 'string' ? metadata.Name : undefined;
  const regions = Object.entries(nbtCompound(root.Regions, 'Regions')).map(([name, entry]) => {
    const tag = nbtCompound(entry, 'Litematica region');
    const region: LitematicaRegion = {
      name,
      position: nbtVector(tag.Position, 'Position'),
      size: nbtVector(tag.Size, 'Size'),
    };
    return { tag, region, geometry: regionGeometry(region) };
  });
  if (!regions.length || regions.length > MAX_REGIONS) {
    throw new Error('Litematica 文件必须有 1 至 1,024 个区域。');
  }
  if (regions.reduce((total, { geometry }) => total + geometry.volume, 0) > MAX_EXCHANGE_CELLS) {
    throw new Error('Litematica 各区域累计体积超过 100 万格。');
  }
  const bounds = boundsOf(regions.map(({ geometry }) => geometry));
  const blocks = new Map<number, SceneBlock>();
  const visited = new Uint8Array(bounds.volume);
  let overlaps = 0;
  let conflicts = 0;
  let entities = 0;
  let ticks = 0;
  // Litematica stores regions in an unordered compound. Stable name order
  // resolves malformed overlaps reproducibly. Void and air never erase solids.
  regions.sort(({ region: a }, { region: b }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const { tag, geometry } of regions) {
    const palette = nbtList(tag.BlockStatePalette, 'BlockStatePalette').map(paletteState);
    if (!palette.length || !(tag.BlockStates instanceof BigInt64Array)) {
      throw new Error('Litematica 区域的调色板或 BlockStates 无效。');
    }
    const tileEntities = new Map<number, CompoundTag>();
    for (const entry of tag.TileEntities === undefined
      ? []
      : nbtList(tag.TileEntities, 'TileEntities')) {
      const entity = nbtCompound(entry, 'TileEntities entry');
      const index = blockIndex(nbtVector(entity, 'TileEntities position'), geometry.size);
      if (tileEntities.has(index)) throw new Error('Litematica 区域包含重复的方块实体坐标。');
      tileEntities.set(index, entity);
    }
    for (const key of ['Entities', 'PendingBlockTicks', 'PendingFluidTicks'] as const) {
      if (tag[key] === undefined) continue;
      const count = nbtList(tag[key], key).length;
      if (key === 'Entities') entities += count;
      else ticks += count;
    }
    const translation = normalize(geometry.min, bounds.min);
    let localIndex = 0;
    for (const state of unpackStates(tag.BlockStates, palette, geometry.volume)) {
      const position = translate(blockPosition(localIndex, geometry.size), translation);
      const index = blockIndex(position, bounds.size);
      const tile = tileEntities.get(localIndex++);
      if (visited[index]) overlaps++;
      visited[index] = 1;
      if (state === AIR) {
        if (tile !== undefined) throw new Error('Litematica 方块实体位于空气格。');
        continue;
      }
      if (tile && state === STRUCTURE_VOID) {
        throw new Error('Litematica 方块实体位于结构空位。');
      }
      const previous = blocks.get(index);
      if (previous && (state === STRUCTURE_VOID || previous.state !== STRUCTURE_VOID)) {
        if (state !== STRUCTURE_VOID && (state !== previous.state || tile || previous.entity)) {
          conflicts++;
        }
        continue;
      }
      const entity = tile === undefined ? undefined : await importBlockEntity(tile, position);
      blocks.set(index, sceneBlock(position, state, entity));
    }
  }
  const warnings: string[] = [];
  if (dataVersion < 0) warnings.push('Litematica 文件缺少 Java 数据版本，沿用源方块状态。');
  if (overlaps) {
    warnings.push(
      `区域有 ${overlaps} 次重叠，其中 ${conflicts} 次方块或实体冲突，按区域名称顺序保留第一个实心方块。`,
    );
  }
  if (entities) warnings.push(`未导入 ${entities} 个普通实体。`);
  if (ticks) warnings.push(`未导入 ${ticks} 个计划的方块或流体刻。`);
  const values = [...blocks.values()];
  customNamespaceWarning(values, warnings);
  return {
    title,
    size: bounds.size,
    offset: bounds.min,
    dataVersion,
    blocks: values,
    warnings,
    regions: regions.map(({ region }) => region),
  };
}
