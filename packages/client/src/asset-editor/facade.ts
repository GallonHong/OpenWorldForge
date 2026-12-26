import type { SchematicDocument } from '../archivox';
import type { SceneBlock } from '../archivox/scene';
import { confirmPartAnnotation } from './annotations';
import type { SmartPartAnnotation } from './types';

// Stable serialized indices. 0 is excluded, including air, interiors and user exclusions.
export const facadeRoles = ['保留', '外墙', '屋面', '地基', '窗框', '玻璃'] as const;
export const faces = ['+Z', '-Z', '+X', '-X', '+Y'] as const;
export type Face = (typeof faces)[number];

export function facadeIndex(
  { size: { width, length } }: SchematicDocument,
  { x, y, z }: SceneBlock,
) {
  return (y * length + z) * width + x;
}

export function facadeProjection(doc: SchematicDocument, face: Face) {
  const { width: w, length: l, height: h } = doc.size;
  const side = face.endsWith('X');
  const top = face === '+Y';
  const width = side ? l : w,
    height = top ? l : h;
  const offsets = new Int32Array(width * height).fill(-1);
  const depth = new Int32Array(offsets.length).fill(-1);
  for (let i = 0; i < doc.blocks.length; i++) {
    const { x, y, z, state } = doc.blocks[i]!;
    if (/^minecraft:(?:(?:void_|cave_)?air|structure_void)$/.test(state)) continue;
    const column = face === '+X' ? l - 1 - z : face === '-X' ? z : face === '-Z' ? w - 1 - x : x;
    const d = top
      ? y
      : face === '+X'
        ? x
        : face === '-X'
          ? w - 1 - x
          : face === '+Z'
            ? z
            : l - 1 - z;
    const at = (top ? z : h - 1 - y) * width + column;
    if (d > depth[at]!) {
      offsets[at] = i;
      depth[at] = d;
    }
  }
  return { width, height, offsets, depth };
}

function name(block: SceneBlock) {
  return block.state.split('[', 1)[0]!;
}

const glass = /^minecraft:(?:(?:[a-z_]+_stained|tinted)_)?glass(?:_pane)?$/;
const fabric =
  /^minecraft:(?:[a-z_]+_(?:planks|wood|log|concrete|terracotta|wool|bricks|tiles|stone|sandstone|block|stairs|slab)|bricks|stone|andesite|diorite|granite|deepslate|cobblestone|sandstone|terracotta|mud|quartz_block|smooth_quartz|calcite)$/;
export function canLabel(block: SceneBlock) {
  const base = name(block);
  return (
    !block.entity &&
    (glass.test(base) || fabric.test(base)) &&
    !/(?:command|structure|note|jigsaw|honey|slime|magma|redstone|target|light|portal|barrier|sculk|moving_piston|bubble_column|copper_bulb)/.test(
      base,
    )
  );
}

// First hits from the four elevations keep enclosed furnishings out of the mask.
// Inset singletons visible through a doorway are not connected facade runs.
export function proposeFacade(doc: SchematicDocument) {
  const { width: w, length: l, height: h } = doc.size;
  const labels = new Uint8Array(w * l * h);
  const top = facadeProjection(doc, '+Y');
  const roofLine = Math.max(2, Math.ceil((h - 1) * 0.65));
  for (const face of faces) {
    const { width, height, offsets, depth } = face === '+Y' ? top : facadeProjection(doc, face);
    for (let i = 0; i < offsets.length; i++) {
      const cell = doc.blocks[offsets[i]!];
      if (!cell || !canLabel(cell)) continue;
      const at = facadeIndex(doc, cell);
      const row = Math.floor(i / width),
        col = i % width;
      const sides = [col ? i - 1 : -1, col < width - 1 ? i + 1 : -1];
      const vertical = [row ? i - width : -1, row < height - 1 ? i + width : -1];
      const adjacent = (p: number) =>
        p >= 0 && offsets[p]! >= 0 && Math.abs(depth[i]! - depth[p]!) <= 1;
      const aligned = (p: number) => p >= 0 && offsets[p]! >= 0 && depth[i] === depth[p];
      if (glass.test(name(cell))) {
        labels[at] = 5;
        continue;
      }
      if (face === '+Y') {
        if (cell.y >= roofLine && sides.some(adjacent) && vertical.some(adjacent)) labels[at] = 2;
        continue;
      }
      if (!sides.some(aligned) || !vertical.some(aligned)) continue;
      if (cell.y === 0) labels[at] = 3;
      else if (
        [...sides, ...vertical].some(
          (p) => adjacent(p) && glass.test(name(doc.blocks[offsets[p]!]!)),
        )
      )
        labels[at] = 4;
      else if (!labels[at]) labels[at] = 1;
    }
  }
  return labels;
}

// Bind the exact local cell set, never the bounding box of several disconnected windows.
export function facadePart(
  doc: SchematicDocument,
  labels: Uint8Array,
  role: number,
  confirmed: boolean,
): SmartPartAnnotation | undefined {
  if (!Number.isInteger(role) || role < 1 || role >= facadeRoles.length) return;
  const min = { x: Infinity, y: Infinity, z: Infinity },
    max = { x: -Infinity, y: -Infinity, z: -Infinity };
  const cells = [];
  for (const block of doc.blocks) {
    if (labels[facadeIndex(doc, block)] !== role || !canLabel(block)) continue;
    const { x, y, z } = block;
    min.x = Math.min(min.x, x);
    min.y = Math.min(min.y, y);
    min.z = Math.min(min.z, z);
    max.x = Math.max(max.x, x);
    max.y = Math.max(max.y, y);
    max.z = Math.max(max.z, z);
    cells.push({ x, y, z });
  }
  if (!cells.length) return;
  const id = 'facade-' + role;
  const part: SmartPartAnnotation = {
    id,
    name: facadeRoles[role]!,
    min,
    max,
    cells,
    role: role === 2 ? 'roof' : 'other',
    materialSlot: id,
    confidence: 'low',
    confirmed: false,
    mutable: true,
  };
  return confirmed ? confirmPartAnnotation([part], id)[0] : part;
}

export const wallMaterials = {
  'minecraft:stone': '石头',
  'minecraft:stone_bricks': '石砖',
  'minecraft:bricks': '红砖',
  'minecraft:andesite': '安山岩',
  'minecraft:quartz_block': '石英块',
  'minecraft:white_concrete': '白色混凝土',
  'minecraft:oak_planks': '橡木木板',
  'minecraft:spruce_planks': '云杉木板',
  'minecraft:dark_oak_planks': '深色橡木木板',
} as const;

// A separate library copy only. No attempt to coerce partial shapes, block states or entities.
export function styledBlocks(
  doc: SchematicDocument,
  confirmedLabels: string,
  role: number,
  target: string,
) {
  const { width, height, length } = doc.size;
  if (
    !Number.isInteger(role) ||
    role < 1 ||
    role > 4 ||
    !Object.hasOwn(wallMaterials, target) ||
    confirmedLabels.length !== width * height * length ||
    !/^[0-5]+$/.test(confirmedLabels)
  )
    throw new Error('请选择已确认的材质部位');
  let changed = 0,
    skipped = 0;
  const blocks = doc.blocks.map((b) => {
    if (confirmedLabels[facadeIndex(doc, b)] !== String(role) || b.state === target) return b;
    if (
      b.entity ||
      !(
        Object.hasOwn(wallMaterials, b.state) ||
        /^minecraft:[a-z_]+_(?:planks|concrete|terracotta|wool)$/.test(b.state)
      )
    ) {
      skipped++;
      return b;
    }
    changed++;
    return { ...b, state: target };
  });
  return { blocks, changed, skipped };
}
