import { captureSnapshot } from '@owf/viewport';
import { stateParts, type VoxelPreview, type XYZ } from '@owf/client';
import {
  slot,
  volume,
  type Block,
  type Snapshot,
} from '../../../../packages/client/src/extraction';
import type { SmartAction, SmartCandidate } from './SmartJob';

export type Guidance = NonNullable<SmartCandidate['guidance']>;
export const groups = ['positive', 'negative', 'shared'] as const;
export type PointKind = (typeof groups)[number];
export type Tool = PointKind | 'erase';
export const emptyGuide: Guidance = { positive: [], negative: [], shared: [] };
export const marker = {
  positive: { label: '正点', sign: '+', color: 0x51ecaa },
  negative: { label: '负点', sign: '−', color: 0xff797e },
  shared: { label: '共享点', sign: '◇', color: 0xffc454 },
};

export function guideAction(
  active: SmartCandidate | undefined,
  tool: Tool,
  hit: number,
): SmartAction {
  if (active && !active.guidance) throw Error('要标记其他对象，请先新建蒙版');
  if (active && !active.reasons.length) throw Error('已确认的蒙版不能覆盖，请新建蒙版或撤销确认');
  if (active?.guidance?.edited) throw Error('已有手工调整，请撤销调整后再细化');
  const guide = active?.guidance ?? emptyGuide;
  const current = groups.find((k) => guide[k].includes(hit));
  if (tool === 'erase' && !current) throw Error('这里没有标记，请点选带标记的方块');
  if (tool === current) throw Error('该点已存在，可切换类型或使用删点');
  const replace = (kind: PointKind) =>
    tool === kind ? [...guide[kind], hit] : guide[kind].filter((i) => i !== hit);
  const slots = replace('positive'),
    negative = replace('negative'),
    shared = replace('shared');
  if (!slots.length)
    throw Error(
      current === 'positive'
        ? '至少保留一个正点。可撤销上次操作或新建蒙版'
        : '请先点选一个主体正点',
    );
  if (slots.length + negative.length + shared.length > 64)
    throw Error('最多 64 个标记，请先删除不需要的点');
  return { op: 'guide', ids: active ? [active.id] : [], slots, negative, shared };
}

// Adapt the same immutable capture used by the six elevations. Keep the source
// slots (including holes) independent of face ordering, camera and cut height.
export function guideScene(src: Snapshot, blocks: readonly Block[]) {
  const { min, size } = src;
  const capture = captureSnapshot(blocks);
  const occupied = new Uint32Array(volume(size));
  const palette: VoxelPreview['palette'] = [{ id: 'minecraft:air', properties: {}, count: 0 }];
  for (const mat of capture.palette)
    palette.push({
      id: mat.id,
      count: mat.count,
      properties: stateParts(mat.state).properties,
      layer: mat.transparent ? 'blend' : undefined,
    });
  for (const { at, material } of capture.cells) occupied[slot(at, size, min)] = material + 1;
  const [sx, , sz] = size;
  const stride = [1, sx * sz, sx];
  const max = size.map((s, i) => min[i]! + s - 1) as XYZ;
  function preview(cutY: number, isolate?: ReadonlySet<number>): VoxelPreview {
    const pages = new Map<string, VoxelPreview['pages'][number]>();
    for (const {
      at: [x, y, z],
      index,
    } of blocks) {
      if (y > cutY || (isolate && !isolate.has(index))) continue;
      const state = occupied[index]!;
      if (!state) continue;
      const at: XYZ = [Math.floor(x / 16), Math.floor(y / 16), Math.floor(z / 16)];
      const key = at.join(',');
      let page = pages.get(key);
      if (!page) {
        page = { at, quads: [] };
        pages.set(key, page);
      }
      const mat = capture.palette[state - 1]!;
      const local: XYZ = [x & 15, y & 15, z & 15];
      if (mat.partial) {
        (page.parts ??= []).push([...local, state]);
        continue;
      }
      const offset = [x - min[0], y - min[1], z - min[2]];
      for (const face of mat.faces) {
        const f = face[3],
          axis = f >> 1,
          delta = f % 2 ? 1 : -1;
        const d = offset[axis]! + delta;
        if (d >= 0 && d < size[axis]! && !(f === 3 && y === cutY)) {
          const next = index + stride[axis]! * delta;
          const id = occupied[next]!;
          if (id && (!isolate || isolate.has(next))) {
            const adjacent = capture.palette[id - 1]!;
            if (id === state || (!adjacent.partial && !adjacent.transparent)) continue;
          }
        }
        // One quad per visible cell lets the viewport recolour exact slots in
        // place; merged rectangles would also colour unrelated neighbours.
        page.quads.push([...local, f, 1, 1, state]);
      }
    }
    return {
      version: 1,
      source: src.source.platform === 'java' ? 'java' : 'bedrock',
      min,
      max,
      palette,
      chunks: pages.size,
      secondary: 0,
      pages: [...pages.values()],
    };
  }
  return { preview, occupied, low: capture.min[1], high: capture.max[1] };
}
