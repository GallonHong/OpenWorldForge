import type { PartBox, Position, SceneBlock } from '../archivox/scene';
import { validateAssetId, validateDisplayName } from '../library/types';
import type { XYZ } from '../voxels';
import type { PartRole, PartTreeNode, SmartPartAnnotation } from './types';

export const PART_ROLE_LABELS: Record<PartRole, string> = {
  road: '道路',
  roof: '屋顶',
  lamp: '路灯',
  protected: '保留体积',
  tower: '主塔',
  pier: '桥墩',
  walkway: '步道',
  other: '其他',
};

export function xyzToKey(pos: XYZ): string {
  return `${pos[0]},${pos[1]},${pos[2]}`;
}

export function positionToXyz(pos: Position): XYZ {
  return [pos.x, pos.y, pos.z];
}

export function xyzToPosition(xyz: XYZ): Position {
  return { x: xyz[0], y: xyz[1], z: xyz[2] };
}

export function validateIntCoord(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < -2147483648 || value > 2147483647) {
    throw new Error(`${label}必须为 32 位整数`);
  }
  return value;
}

export function normalizePartBox(min: XYZ, max: XYZ): PartBox {
  const minX = validateIntCoord(min[0], '最小角 X');
  const minY = validateIntCoord(min[1], '最小角 Y');
  const minZ = validateIntCoord(min[2], '最小角 Z');
  const maxX = validateIntCoord(max[0], '最大角 X');
  const maxY = validateIntCoord(max[1], '最大角 Y');
  const maxZ = validateIntCoord(max[2], '最大角 Z');
  if (minX > maxX || minY > maxY || minZ > maxZ) {
    throw new Error('框选范围无效：最小角不能大于最大角');
  }
  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
  };
}

export function pointInPartBox(pos: XYZ, box: PartBox): boolean {
  return (
    pos[0] >= box.min.x &&
    pos[0] <= box.max.x &&
    pos[1] >= box.min.y &&
    pos[1] <= box.max.y &&
    pos[2] >= box.min.z &&
    pos[2] <= box.max.z
  );
}

export function pointInPart(pos: XYZ, part: SmartPartAnnotation): boolean {
  if (part.cells && part.cells.length > 0) {
    return part.cells.some((c) => c.x === pos[0] && c.y === pos[1] && c.z === pos[2]);
  }
  if (part.boxes && part.boxes.length > 0) {
    return part.boxes.some((b) => pointInPartBox(pos, b));
  }
  return pointInPartBox(pos, part);
}

export function findPartsAtPoint(
  parts: readonly SmartPartAnnotation[],
  pos: XYZ,
): SmartPartAnnotation[] {
  return parts.filter((part) => pointInPart(pos, part));
}

export function partVolume(part: SmartPartAnnotation): number {
  if (part.cells && part.cells.length > 0) return part.cells.length;
  if (part.boxes && part.boxes.length > 0) {
    return part.boxes.reduce((sum, b) => sum + boxCellCount(b), 0);
  }
  return boxCellCount(part);
}

/**
 * Resolves the most specific (smallest-volume) annotated part containing `pos`.
 * Ensures a root/container node spanning the full asset box never steals cells from leaf parts.
 */
export function findOwningPart(
  parts: readonly SmartPartAnnotation[],
  pos: XYZ,
): SmartPartAnnotation | undefined {
  const matches = findPartsAtPoint(parts, pos);
  if (matches.length === 0) return undefined;
  let best = matches[0]!;
  let bestVol = partVolume(best);
  for (let i = 1; i < matches.length; i++) {
    const candidate = matches[i]!;
    const vol = partVolume(candidate);
    if (vol < bestVol || (vol === bestVol && candidate.role !== 'other' && best.role === 'other')) {
      best = candidate;
      bestVol = vol;
    }
  }
  return best;
}

export function boxCellCount(box: PartBox): number {
  return (box.max.x - box.min.x + 1) * (box.max.y - box.min.y + 1) * (box.max.z - box.min.z + 1);
}

export function validatePartsNonCyclic(parts: readonly SmartPartAnnotation[]): void {
  const byId = new Map<string, SmartPartAnnotation>();
  for (const part of parts) {
    if (byId.has(part.id)) {
      throw new Error(`构件标识重复：${part.id}`);
    }
    byId.set(part.id, part);
  }
  for (const part of parts) {
    const visited = new Set<string>([part.id]);
    let cursor = part.parent;
    while (cursor) {
      if (visited.has(cursor)) {
        throw new Error(`检测到构件父级循环引用：${part.id}`);
      }
      visited.add(cursor);
      cursor = byId.get(cursor)?.parent;
    }
  }
}

export function buildPartTree(parts: readonly SmartPartAnnotation[]): PartTreeNode[] {
  validatePartsNonCyclic(parts);
  const childrenMap = new Map<string | undefined, SmartPartAnnotation[]>();
  const knownIds = new Set(parts.map((p) => p.id));

  for (const part of parts) {
    const parentId = part.parent && knownIds.has(part.parent) ? part.parent : undefined;
    const list = childrenMap.get(parentId) ?? [];
    list.push(part);
    childrenMap.set(parentId, list);
  }

  const build = (parentId: string | undefined, depth: number): PartTreeNode[] => {
    const list = childrenMap.get(parentId) ?? [];
    return list.map((part) => ({
      part,
      depth,
      children: build(part.id, depth + 1),
    }));
  };

  return build(undefined, 0);
}

export interface AnnotatePartInput {
  id: string;
  name: string;
  role: PartRole;
  min: XYZ;
  max: XYZ;
  parent?: string;
  mutable?: boolean;
  protectedVolume?: boolean;
  materialSlot?: string;
  note?: string;
  tags?: string[];
}

export function annotatePartBox(
  existing: readonly SmartPartAnnotation[],
  input: AnnotatePartInput,
): SmartPartAnnotation[] {
  const id = validateAssetId(input.id.trim());
  const name = validateDisplayName(input.name);
  const box = normalizePartBox(input.min, input.max);
  const isProtected = input.protectedVolume ?? input.role === 'protected';
  if (input.parent === id) {
    throw new Error('构件不能将自身设为父级');
  }
  const nextPart: SmartPartAnnotation = {
    id,
    name,
    role: input.role,
    min: box.min,
    max: box.max,
    manual: true,
    confidence: 'manual',
    confirmed: true,
    mutable: isProtected ? false : (input.mutable ?? true),
    ...(isProtected ? { protectedVolume: true } : {}),
    ...(input.parent ? { parent: input.parent } : {}),
    ...(input.materialSlot ? { materialSlot: input.materialSlot } : {}),
    ...(input.note ? { note: input.note.trim() } : {}),
    ...(input.tags?.length ? { tags: [...input.tags] } : {}),
  };

  const idx = existing.findIndex((p) => p.id === id);
  const updated =
    idx >= 0 ? existing.map((p, i) => (i === idx ? nextPart : p)) : [...existing, nextPart];
  validatePartsNonCyclic(updated);
  return updated;
}

/**
 * Generates optional low-confidence suggestions from block patterns.
 * Per S01, unconfirmed low-confidence suggestions NEVER participate in automatic updates.
 */
export function suggestAutoParts(
  blocks: readonly SceneBlock[],
  existing: readonly SmartPartAnnotation[],
): SmartPartAnnotation[] {
  const existingIds = new Set(existing.map((p) => p.id));
  const suggestions: SmartPartAnnotation[] = [];

  const buckets: Array<{
    id: string;
    name: string;
    role: PartRole;
    match: (s: string) => boolean;
  }> = [
    {
      id: 'auto-lamp-candidate',
      name: '候选路灯（待确认）',
      role: 'lamp',
      match: (s) => /lantern|torch|glowstone|sea_lantern|redstone_lamp/.test(s),
    },
    {
      id: 'auto-road-candidate',
      name: '候选路面（待确认）',
      role: 'road',
      match: (s) => /stone_bricks|cobblestone|polished_andesite|blackstone|asphalt/.test(s),
    },
  ];

  for (const bucket of buckets) {
    if (existingIds.has(bucket.id)) continue;
    const matched = blocks.filter((b) => bucket.match(b.state));
    if (matched.length === 0) continue;
    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity;
    let maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity;
    for (const b of matched) {
      if (b.x < minX) minX = b.x;
      if (b.y < minY) minY = b.y;
      if (b.z < minZ) minZ = b.z;
      if (b.x > maxX) maxX = b.x;
      if (b.y > maxY) maxY = b.y;
      if (b.z > maxZ) maxZ = b.z;
    }
    suggestions.push({
      id: bucket.id,
      name: bucket.name,
      role: bucket.role,
      min: { x: minX, y: minY, z: minZ },
      max: { x: maxX, y: maxY, z: maxZ },
      confidence: 'low',
      confirmed: false,
      mutable: true,
      note: '低置信自动识别候选，未经确认不参与升级或改写',
    });
  }

  return [...existing, ...suggestions];
}

export function confirmPartAnnotation(
  parts: readonly SmartPartAnnotation[],
  partId: string,
): SmartPartAnnotation[] {
  let found = false;
  const next = parts.map((p) => {
    if (p.id !== partId) return p;
    found = true;
    return {
      ...p,
      confirmed: true,
      confidence: p.confidence === 'low' ? ('high' as const) : p.confidence,
    };
  });
  if (!found) {
    throw new Error(`未找到构件：${partId}`);
  }
  return next;
}

export function rejectPartAnnotation(
  parts: readonly SmartPartAnnotation[],
  partId: string,
): SmartPartAnnotation[] {
  return parts
    .filter((p) => p.id !== partId)
    .map((p) => (p.parent === partId ? { ...p, parent: undefined } : p));
}
