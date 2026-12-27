import { Vector3 } from 'three';
import { stateParts, type XYZ } from '@owf/client';
import { blockColor, locateCell } from '../voxels';
import { shapeFaces, type DrawQuad } from '../shapes';
import type { CaptureMaterials, CaptureSampler } from './materials';

export type CaptureBlock = Readonly<{ x: number; y: number; z: number; state: string }>;
export type CaptureSlice = { axis: 0 | 1 | 2; min: number; max: number };
export type CaptureView = keyof typeof views;
export const elevations = ['front', 'right', 'back', 'left'] as const;

// Directions in world space, ordered screen right, screen down, towards eye.
// The axis normal is also the existing mesh face index for this projection.
const views = {
  front: [1, -2, 3],
  right: [-3, -2, 1],
  back: [-1, -2, -3],
  left: [3, -2, -1],
  top: [1, 3, 2],
  bottom: [1, -3, -2],
} as const;

function materialFor(state: string, index: number) {
  const { name: id, properties } = stateParts(state);
  const partial =
    /(_slab|_stairs|_fence|_carpet|trapdoor|glass_pane)$|:(iron_bars|snow|snow_layer|ladder|carpet|fence)$/.test(
      id,
    ) &&
    !id.includes('double_') &&
    properties.type !== 'double';
  const transparent =
    /(glass|glass_pane)$|:(water|flowing_water|ice|slime_block|honey_block|bubble_column)$/.test(
      id,
    );
  const faces = partial
    ? shapeFaces([0, 0, 0, index], { id, properties, count: 1 })
    : Array.from({ length: 6 }, (_, face): DrawQuad => [0, 0, 0, face, 1, 1, index]);
  return { id, state, count: 0, color: blockColor(id), transparent, partial, faces };
}

export function captureSnapshot(blocks: readonly CaptureBlock[]) {
  const min: XYZ = [Infinity, Infinity, Infinity],
    max: XYZ = [-Infinity, -Infinity, -Infinity];
  const palette: ReturnType<typeof materialFor>[] = [];
  const lookup = new Map<string, number>();
  const seen = new Set<string>();
  const cells: { at: XYZ; material: number }[] = [];
  for (const { x, y, z, state } of blocks) {
    const at: XYZ = [x, y, z];
    if (at.some((n) => !Number.isInteger(n) || n < -2147483648 || n > 2147483647))
      throw Error('摄影棚需要整数方块坐标');
    const key = at.join(',');
    if (seen.has(key)) throw Error('摄影棚收到重复坐标 ' + key);
    seen.add(key);
    if (/^(?:minecraft:)?(?:air|cave_air|void_air)$/.test(state)) continue;
    let index = lookup.get(state);
    if (index === undefined) {
      index = palette.length;
      palette.push(materialFor(state, index));
      lookup.set(state, index);
    }
    palette[index]!.count++;
    cells.push({ at, material: index });
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i]!, at[i]!);
      max[i] = Math.max(max[i]!, at[i]!);
    }
  }
  if (!cells.length) throw Error('没有可拍摄的非空气方块');
  const size = min.map((v, i) => max[i]! - v + 1) as XYZ;
  const materials = palette
    .map(({ state, count }) => ({ state, count }))
    .sort((a, b) => b.count - a.count || a.state.localeCompare(b.state));
  return { revision: crypto.randomUUID(), min, max, size, cells, palette, materials };
}

type Snapshot = ReturnType<typeof captureSnapshot>;
export type FrameOptions = { size?: number; padding?: number; zoom?: number; slice?: CaptureSlice };
function camera(source: Snapshot, view: CaptureView, options: FrameOptions) {
  const { size = 1024, padding = Math.round(size / 16), zoom = 1, slice } = options;
  if (
    !Number.isInteger(size) ||
    size < 1 ||
    size > 2048 ||
    !Number.isInteger(padding) ||
    padding < 0 ||
    2 * padding >= size ||
    !Number.isFinite(zoom) ||
    zoom <= 0 ||
    zoom > 64
  )
    throw Error('摄影棚分辨率、留白或缩放无效');
  if (
    slice &&
    (![0, 1, 2].includes(slice.axis) ||
      !Number.isInteger(slice.min) ||
      !Number.isInteger(slice.max) ||
      slice.min > slice.max)
  )
    throw Error('剖面范围无效');
  const directions = views[view];
  const [u, v, d] = directions.map((n) => Math.abs(n) - 1) as XYZ;
  const face = 2 * d + Number(directions[2] > 0);
  const scale = ((size - 2 * padding) * zoom) / Math.max(...source.size);
  const center = source.min.map((n, i) => n + source.size[i]! / 2) as XYZ;
  const eye = [...center] as XYZ;
  eye[d] = directions[2] > 0 ? source.max[d]! + 2 : source.min[d]! - 1;
  return {
    frameId: crypto.randomUUID(),
    revision: source.revision,
    view,
    projection: 'orthographic' as const,
    origin: source.min,
    center,
    eye,
    directions,
    face,
    u,
    v,
    d,
    size,
    padding,
    zoom,
    pixelsPerBlock: scale,
    pixelOrigin: 'top-left' as const,
    cropped: Math.max(source.size[u]!, source.size[v]!) * scale > size,
    slice: slice ? { ...slice } : null,
  };
}

// Each axis-aligned orthographic ray stays in a single column. Cull behind
// the nearest full opaque block before expanding any pixel rectangles. A
// stair, pane or transparent surface never hides an entire column here.
function surfaces(source: Snapshot, c: ReturnType<typeof camera>) {
  const columns = new Map<string, { depth: number; id: number }>();
  const extras: { depth: number; id: number; key: string }[] = [];
  let included = 0;
  for (const [i, cell] of source.cells.entries()) {
    const { at, material } = cell;
    const s = c.slice;
    if (s && (at[s.axis] < s.min || at[s.axis] > s.max)) continue;
    included++;
    const key = at[c.u] + ',' + at[c.v];
    const depth = Math.abs(c.eye[c.d]! - at[c.d]! - 0.5);
    const mat = source.palette[material]!;
    if (mat.partial || mat.transparent) extras.push({ depth, id: i + 1, key });
    else if (depth < (columns.get(key)?.depth ?? Infinity)) columns.set(key, { depth, id: i + 1 });
  }
  const list: { depth: number; id: number; q: DrawQuad }[] = [];
  function add(id: number) {
    const cell = source.cells[id - 1]!;
    for (const q of source.palette[cell.material]!.faces) {
      if (q[3] !== c.face) continue;
      const plane = cell.at[c.d]! + (q.corner?.[c.d] ?? q[3] % 2);
      list.push({ id, q, depth: Math.abs(c.eye[c.d]! - plane) });
    }
  }
  for (const { id } of columns.values()) add(id);
  for (const { id, depth, key } of extras)
    if (depth < (columns.get(key)?.depth ?? Infinity)) add(id);
  list.sort((a, b) => b.depth - a.depth);
  return { list, included };
}

export function renderCapture(
  source: Snapshot,
  view: CaptureView,
  options: FrameOptions = {},
  sampler?: CaptureSampler,
) {
  const c = camera(source, view, options);
  const { size, pixelsPerBlock: scale } = c;
  const ids = new Uint32Array(size * size);
  const depth = new Float32Array(size * size).fill(Infinity);
  const rgba = new Uint8ClampedArray(size * size * 4);
  const { list, included } = surfaces(source, c);
  const point: XYZ = [0, 0, 0];
  const stepX = Math.sign(c.directions[0]) / scale,
    stepY = Math.sign(c.directions[1]) / scale;
  function span(axis: number, sign: number, at: XYZ, q: DrawQuad) {
    const start = at[axis]! - c.center[axis]! + (q.corner?.[axis] ?? 0);
    const width = q[axis === (c.d + 1) % 3 ? 4 : 5];
    // Samples are at pixel centres. Half-open spans prevent seams even
    // for reversed axes, negative coordinates and non-integral zoom.
    const lo = size / 2 + (sign > 0 ? start : -start - width) * scale;
    return [
      Math.max(0, Math.ceil(lo - 0.5)),
      Math.min(size, Math.ceil(lo + width * scale - 0.5)),
    ] as const;
  }
  for (const { id, q, depth: z } of list) {
    const cell = source.cells[id - 1]!;
    const mat = source.palette[cell.material]!;
    const [x0, x1] = span(c.u, c.directions[0], cell.at, q);
    const [y0, y1] = span(c.v, c.directions[1], cell.at, q);
    const shade = 1 - (0.23 * (z - 1)) / source.size[c.d]!;
    point[c.d] = c.eye[c.d]! - Math.sign(c.directions[2]) * z;
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const p = y * size + x;
        if (ids[p] === id && mat.transparent) {
          depth[p] = z;
          continue;
        }
        ids[p] = id;
        depth[p] = z;
        // Extraction recognises geometric faces, including the clear part of
        // a texture. Never let a pack change membership or pixel queries.
        let rgb = mat.color;
        if (sampler) {
          point[c.u] = c.center[c.u]! + stepX * (x + 0.5 - size / 2);
          point[c.v] = c.center[c.v]! + stepY * (y + 0.5 - size / 2);
          const sampled = sampler.color(
            cell.material,
            c.face,
            point[0],
            point[1],
            point[2],
            mat.color,
            1 / scale,
          );
          if (sampled >= 0) rgb = sampled;
        }
        const r = rgb >> 16,
          g = (rgb >> 8) & 255,
          b = rgb & 255;
        const edge = scale >= 8 && (x === x0 || y === y0);
        const brightness = edge ? shade * 0.8 : shade;
        const k = p * 4;
        const alpha = mat.transparent ? 0.48 : 1;
        const under = (rgba[k + 3]! / 255) * (1 - alpha);
        const a = alpha + under;
        rgba[k] = (r * brightness * alpha + rgba[k]! * under) / a;
        rgba[k + 1] = (g * brightness * alpha + rgba[k + 1]! * under) / a;
        rgba[k + 2] = (b * brightness * alpha + rgba[k + 2]! * under) / a;
        rgba[k + 3] = a * 255;
      }
  }
  return { camera: c, rgba, depth, ids, included };
}
export type CaptureFrame = ReturnType<typeof renderCapture>;

export async function renderMaterialCapture(
  source: Snapshot,
  view: CaptureView,
  options: FrameOptions,
  materials: CaptureMaterials | undefined,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  let sampler: CaptureSampler | undefined;
  if (materials) {
    const src = { palette: source.palette.map((m) => m.state) };
    const direction = views[view][2];
    try {
      await materials.prepare(src, signal, (Math.abs(direction) - 1) * 2 + Number(direction > 0));
      sampler = materials.sampler(src);
    } catch {
      // Local errors may include paths. An unreadable pack is a display-only failure.
      signal.throwIfAborted();
    }
  }
  signal.throwIfAborted();
  const frame = renderCapture(source, view, options, sampler);
  const matched = sampler?.matched ?? 0;
  const fallback = (sampler?.missing ?? 0) + (sampler?.clipped ?? 0);
  const material = {
    mode: matched ? 'local' : 'schematic',
    percent: matched ? Math.floor((100 * matched) / (matched + fallback)) : 0,
    reason: matched ? undefined : !materials ? '未启用材质包' : '当前可见面无可用材质',
  };
  return { frame, material };
}

export function resolvePixel(
  source: Snapshot,
  frame: CaptureFrame,
  currentFrameId: string,
  x: number,
  y: number,
) {
  const c = frame.camera;
  if (c.revision !== source.revision || c.frameId !== currentFrameId)
    throw Error('画面已过期，请重新点选');
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= c.size || y >= c.size)
    throw Error('像素超出画面');
  const p = y * c.size + x;
  const id = frame.ids[p]!;
  if (!id) return null;
  const cell = source.cells[id - 1]!;
  const material = source.palette[cell.material]!;
  const page = cell.at.map((n) => Math.floor(n / 16)) as XYZ;
  const local = cell.at.map((n, i) => n - page[i]! * 16) as XYZ;
  const point = new Vector3(...c.center);
  for (const [offset, axis, sign] of [
    [x, c.u, c.directions[0]],
    [y, c.v, c.directions[1]],
  ] as const) {
    point.setComponent(
      axis,
      c.center[axis]! + (Math.sign(sign) * (offset + 0.5 - c.size / 2)) / c.pixelsPerBlock,
    );
  }
  point.setComponent(c.d, c.eye[c.d]! - Math.sign(c.directions[2]) * frame.depth[p]!);
  const relative = point.clone().sub(new Vector3(...page).multiplyScalar(16));
  const hit = locateCell(page, [...local, c.face, 1, 1, cell.material], relative);
  const edge =
    x === 0 ||
    y === 0 ||
    x === c.size - 1 ||
    y === c.size - 1 ||
    [p - 1, p + 1, p - c.size, p + c.size].some((i) => frame.ids[i] !== id);
  return {
    ...hit,
    id,
    edge,
    point: point.toArray(),
    depth: frame.depth[p]!,
    stateName: material.state,
    transparent: material.transparent,
  };
}
