import { blockColor, captureSnapshot, renderCapture } from '@owf/viewport';
import type { PlanPreview, XYZ } from '@owf/client';
import type { PlanSampler } from './plan-materials';
import type { Runs } from './plan-audit';
import { paintPlan } from '../plan-map';
import { tierColor } from '../town-map';

export const pixels = 384;
export const views = ['top', 'iso', 'section', 'walk', 'roads', 'trips', 'unreachable'] as const;
export type View = (typeof views)[number];
export type Camera = {
  view: View;
  x: number;
  z: number;
  span: number;
  level: number;
  heading: 'north' | 'east' | 'south' | 'west';
};
type Hit = { at: XYZ; face: string; source: 'column' | 'block' | 'route' };
type Project = (at: XYZ) => number[] | undefined;
export type Surface = {
  ctx?: CanvasRenderingContext2D;
  pick: (u: number, v: number) => Hit | undefined;
  project: Project;
  directions: string;
};

function canvas() {
  if (typeof document === 'undefined') return;
  const el = document.createElement('canvas');
  el.width = el.height = pixels;
  return el.getContext('2d') ?? undefined;
}
const col = (x: number, z: number) => (z + 64) * 128 + x + 64;
const xy = (u: number, v: number) =>
  u >= 0 && u < pixels && v >= 0 && v < pixels ? [Math.floor(u), Math.floor(v)] : undefined;
function overview(map: PlanPreview, c: Camera): Surface {
  const ctx = canvas(),
    left = c.x - c.span / 2,
    top = c.z - c.span / 2,
    scale = pixels / c.span;
  const project: Project = ([x, , z]) => xy((x - left + 0.5) * scale, (z - top + 0.5) * scale);
  const routes = new Map<number, XYZ>();
  if (ctx) {
    const tmp = document.createElement('canvas');
    tmp.width = tmp.height = 768;
    paintPlan(tmp.getContext('2d')!, map);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      tmp,
      (left + 64) * 6,
      (top + 64) * 6,
      c.span * 6,
      c.span * 6,
      0,
      0,
      pixels,
      pixels,
    );
  }
  function paint(at: XYZ, color: string) {
    const [x, , z] = at;
    routes.set(col(x, z), at);
    if (!ctx) return;
    ctx.fillStyle = color;
    ctx.fillRect((x - left) * scale, (z - top) * scale, scale, scale);
  }
  const city = map.city;
  if (city) {
    for (const [x, z] of city.roadCells) {
      const y = map.columns[col(x, z)]?.[0];
      if (y !== undefined) paint([x, y, z], '#b3a893');
    }
    for (const street of city.streets)
      for (const p of street.points) paint(p, tierColor[street.tier ?? 'lane']);
    if (c.view !== 'roads') {
      for (const b of city.buildings) {
        const [x, y, z] = b.origin;
        for (let i = 0; i < b.size[0]; i++)
          for (let j = 0; j < b.size[2]; j++) paint([x + i, y + b.size[1] - 1, z + j], '#52484b');
      }
      for (const o of city.joint?.objects ?? []) {
        if (o.state === 'removed') continue;
        const [[x, , z], [x1, y1, z1]] = o.bounds;
        for (let i = x; i <= x1; i++)
          for (let j = z; j <= z1; j++)
            paint([i, y1, j], o.level === 'asset' ? '#634b3e' : '#9b9fa7');
        for (const d of o.doors)
          for (const p of d.path) paint(p, d.reserved ? '#ed976a' : '#60e6cb');
      }
      if (c.view === 'trips')
        for (const route of [...(city.joint?.routes ?? [])].sort((a, b) => a.demand - b.demand)) {
          for (const p of route.path)
            paint(p, route.demand > 20 ? '#e93f6b' : route.demand > 5 ? '#f69a53' : '#f5ef89');
        }
      if (c.view === 'unreachable') {
        for (const r of city.joint?.relations ?? [])
          if (r.at && r.status !== 'met')
            paint(r.at, r.status === 'unknown' ? '#ffc456' : '#ff1244');
        for (const issue of city.issues)
          if (issue.at) {
            const [x, z] = issue.at,
              level = map.columns[col(x, z)]?.[0];
            if (level !== undefined) paint([x, level, z], '#ff1244');
          }
      }
    }
  }
  // Semantic overlays are labelled separately: a roof envelope isn't proof of a solid voxel.
  const hits = new Int32Array(pixels * pixels).fill(-1);
  for (let v = 0; v < pixels; v++)
    for (let u = 0; u < pixels; u++) {
      const x = Math.floor(left + (u + 0.5) / scale),
        z = Math.floor(top + (v + 0.5) / scale);
      if (x >= -64 && x < 64 && z >= -64 && z < 64) hits[v * pixels + u] = col(x, z);
    }
  return {
    ctx,
    project,
    directions: '右 +X 东，下 +Z 南。平面示意，包围范围不等同于实心格。',
    pick(u, v) {
      const i = hits[v * pixels + u]!,
        p = routes.get(i);
      if (p) return { at: p, face: 'projection', source: 'route' };
      const column = map.columns[i];
      if (!column) return;
      return {
        at: [(i % 128) - 64, column[1] ?? column[0], Math.floor(i / 128) - 64],
        face: '+Y',
        source: 'column',
      };
    },
  };
}

function texturedTop(src: Runs, c: Camera, sampler: PlanSampler): Surface {
  const ctx = canvas(),
    img = ctx?.createImageData(pixels, pixels),
    left = c.x - c.span / 2,
    top = c.z - c.span / 2;
  const project: Project = ([x, , z]) =>
    xy(((x - left + 0.5) * pixels) / c.span, ((z - top + 0.5) * pixels) / c.span);
  const records = new Map<number, Runs['runs']>();
  for (const span of src.runs) {
    const key = span[1] * 128 + span[0];
    let column = records.get(key);
    if (!column) {
      column = [];
      records.set(key, column);
    }
    column.push(span);
  }
  const colors = src.palette.map((s) => blockColor(s.split('[')[0]!)),
    hits = new Int32Array(pixels * pixels).fill(-1);
  for (let v = 0; v < pixels; v++)
    for (let u = 0; u < pixels; u++) {
      const x = left + ((u + 0.5) * c.span) / pixels,
        z = top + ((v + 0.5) * c.span) / pixels;
      if (x < -64 || z < -64 || x >= 64 || z >= 64) continue;
      const i = col(Math.floor(x), Math.floor(z)),
        column = records.get(i);
      if (!column) continue;
      const k = v * pixels + u;
      for (let j = column.length - 1; j >= 0; j--) {
        const [, , bottom, n, id] = column[j]!,
          y = bottom + n - 1;
        const color = sampler.color(id, 3, x, y, z, colors[id]!, c.span / pixels);
        if (color < 0) continue;
        hits[k] = i * src.height + y;
        if (img) {
          img.data[4 * k] = color >> 16;
          img.data[4 * k + 1] = (color >> 8) & 255;
          img.data[4 * k + 2] = color & 255;
          img.data[4 * k + 3] = 255;
        }
        break;
      }
    }
  if (ctx && img) ctx.putImageData(img, 0, 0);
  return {
    ctx,
    project,
    directions: '右 +X 东，下 +Z 南，副本可见顶面，异形块按占据格。',
    pick(u, v) {
      const k = hits[v * pixels + u]!;
      if (k < 0) return;
      const i = Math.floor(k / src.height);
      return {
        at: [(i % 128) - 64, (k % src.height) + src.offset[1], Math.floor(i / 128) - 64],
        face: '+Y',
        source: 'block',
      };
    },
  };
}

function section(src: Runs, c: Camera, sampler?: PlanSampler): Surface {
  const ctx = canvas(),
    left = c.x - c.span / 2,
    top = c.z - c.span / 2;
  const project: Project = ([x, y, z]) =>
    y === c.level
      ? xy(((x - left + 0.5) * pixels) / c.span, ((z - top + 0.5) * pixels) / c.span)
      : undefined;
  const blocks = [];
  for (const [i, j, y, n, id] of src.runs) {
    const x = i - 64,
      z = j - 64;
    if (c.level >= src.offset[1] + y && c.level < src.offset[1] + y + n && project([x, c.level, z]))
      blocks.push({ x, y: c.level, z, state: src.palette[id]! });
  }
  const directions = '右 +X 东，下 +Z 南，仅显示指定 Y 的实际方块';
  if (!blocks.length) return { ctx, project, directions, pick: () => undefined };
  const source = captureSnapshot(blocks);
  // Fix framing independently of the non-air extent, including an empty outer border.
  source.min = [left, c.level, top];
  source.max = [left + c.span - 1, c.level, top + c.span - 1];
  source.size = [c.span, 1, c.span];
  const frame = renderCapture(source, 'top', { size: pixels, padding: 0 });
  if (sampler) {
    const ids = source.palette.map((m) => src.palette.indexOf(m.state));
    for (let k = 0; k < frame.ids.length; k++) {
      const cell = source.cells[frame.ids[k]! - 1];
      if (!cell) continue;
      const x = left + (((k % pixels) + 0.5) * c.span) / pixels,
        z = top + ((Math.floor(k / pixels) + 0.5) * c.span) / pixels;
      const color = sampler.color(
        ids[cell.material]!,
        3,
        x,
        c.level,
        z,
        source.palette[cell.material]!.color,
        c.span / pixels,
      );
      if (color < 0) {
        frame.ids[k] = 0;
        frame.rgba[4 * k + 3] = 0;
        continue;
      }
      frame.rgba[4 * k] = color >> 16;
      frame.rgba[4 * k + 1] = (color >> 8) & 255;
      frame.rgba[4 * k + 2] = color & 255;
      frame.rgba[4 * k + 3] = 255;
    }
  }
  if (ctx) {
    const img = ctx.createImageData(pixels, pixels);
    img.data.set(frame.rgba);
    ctx.putImageData(img, 0, 0);
  }
  return {
    ctx,
    project,
    directions,
    pick(u, v) {
      const cell = source.cells[frame.ids[v * pixels + u]! - 1];
      if (cell) return { at: cell.at, face: '+Y', source: 'block' };
    },
  };
}

// Oblique and eye-level views use the blueprint occupancy grid, independent of
// the live WebGL camera. Each pixel remembers the first voxel and entering face.
function oblique(src: Runs, c: Camera, sampler?: PlanSampler): Surface {
  const ctx = canvas(),
    img = ctx?.createImageData(pixels, pixels),
    rgba = img?.data;
  const y0 = src.offset[1],
    h = src.height,
    grid = new Uint16Array(128 * 128 * h);
  const colors = src.palette.map((s) => blockColor(s.split('[')[0]!));
  for (const [x, z, y, n, index] of src.runs) {
    const i = (z * 128 + x) * h + y;
    grid.fill(index, i, i + n);
  }
  const hits = new Int32Array(pixels * pixels).fill(-1),
    faces = new Int8Array(hits.length);
  const walk = c.view === 'walk',
    half = pixels / 2,
    focal = half * 1.15;
  const [hx, hz] = ({ north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] } as const)[
    c.heading
  ];
  const rx = -hz,
    rz = hx,
    root = Math.SQRT1_2;
  // sliceY is the Y of the supporting block. Its walkable top is one
  // block higher, before adding the player's eye height.
  if (
    walk &&
    [c.level + 1, c.level + 2].some(
      (y) => y >= y0 && y < y0 + h && grid[col(c.x, c.z) * h + y - y0],
    )
  )
    throw Error('行人站位被方块挡住，请选择已接通的门槛或道路上的脚下方块。');
  const ox = c.x + 0.5,
    oy = walk ? c.level + 2.62 : c.level + 0.5,
    oz = c.z + 0.5;
  const project: Project = ([x, y, z]) => {
    const a = x + 0.5 - ox,
      b = y + 0.5 - oy,
      d = z + 0.5 - oz,
      side = a * rx + d * rz,
      forward = a * hx + d * hz;
    if (walk)
      return forward > 0.1
        ? xy(half + (focal * side) / forward, half - (focal * b) / forward)
        : undefined;
    return xy(
      half + ((side + forward) * root * pixels) / c.span,
      half + ((side - forward - 2 * b) * pixels) / c.span / Math.sqrt(6),
    );
  };
  const sign = (d: number) => (d < 0 ? -1 : 1);
  for (let v = 0; v < pixels; v++)
    for (let u = 0; u < pixels; u++) {
      const k = v * pixels + u,
        side = u + 0.5 - half,
        down = v + 0.5 - half;
      const a = ((side * c.span) / pixels) * root,
        b = (down * c.span) / pixels / Math.sqrt(6);
      const dx = walk ? hx + (side * rx) / focal : hx - rx,
        dy = walk ? -down / focal : -1,
        dz = walk ? hz + (side * rz) / focal : hz - rz;
      const x0 = ox + (walk ? 0 : (a + b) * rx + (a - b) * hx) - dx * (walk ? 0 : 180);
      const z0 = oz + (walk ? 0 : (a + b) * rz + (a - b) * hz) - dz * (walk ? 0 : 180);
      const yStart = oy + (walk ? 0 : -2 * b + 180);
      const tx = 1 / dx,
        ty = 1 / dy,
        tz = 1 / dz;
      const ax = (-64 - x0) * tx,
        bx = (64 - x0) * tx,
        ay = (y0 - yStart) * ty,
        by = (y0 + h - yStart) * ty,
        az = (-64 - z0) * tz,
        bz = (64 - z0) * tz;
      const near = Math.max(0, Math.min(ax, bx), Math.min(ay, by), Math.min(az, bz)),
        far = Math.min(Math.max(ax, bx), Math.max(ay, by), Math.max(az, bz), walk ? c.span : 360);
      if (near >= far) continue;
      const t = near + 0.000001,
        sx = sign(dx),
        sy = sign(dy),
        sz = sign(dz);
      let x = Math.floor(x0 + dx * t),
        y = Math.floor(yStart + dy * t),
        z = Math.floor(z0 + dz * t);
      let mx = (x + (sx > 0 ? 1 : 0) - x0) * tx,
        my = (y + (sy > 0 ? 1 : 0) - yStart) * ty,
        mz = (z + (sz > 0 ? 1 : 0) - z0) * tz;
      let entry = near;
      let face = near === Math.min(ax, bx) ? -sx : near === Math.min(az, bz) ? -sz * 3 : -sy * 2;
      while (x >= -64 && x < 64 && z >= -64 && z < 64 && y >= y0 && y < y0 + h) {
        const i = col(x, z) * h + y - y0,
          id = grid[i]!;
        if (id) {
          const faceIndex = (Math.abs(face) - 1) * 2 + Number(face > 0);
          const color =
            sampler?.color(
              id,
              faceIndex,
              x0 + dx * entry,
              yStart + dy * entry,
              z0 + dz * entry,
              colors[id]!,
              // The projected area of a voxel face shrinks with distance
              // and grazing angle. Do not supersample or alter ray hits.
              walk
                ? entry /
                    focal /
                    Math.sqrt(
                      Math.max(0.05, Math.abs(faceIndex < 2 ? dx : faceIndex < 4 ? dy : dz)),
                    )
                : (c.span / pixels) * Math.pow(3, 0.25),
            ) ?? colors[id]!;
          if (color >= 0) {
            hits[k] = i;
            faces[k] = face;
            if (rgba) {
              const shade = Math.abs(face) === 1 ? 0.72 : Math.abs(face) === 3 ? 0.87 : 1;
              rgba[4 * k] = (color >> 16) * shade;
              rgba[4 * k + 1] = ((color >> 8) & 255) * shade;
              rgba[4 * k + 2] = (color & 255) * shade;
              rgba[4 * k + 3] = 255;
            }
            break;
          }
        }
        const next = Math.min(mx, my, mz);
        entry = next;
        if (next >= far) break;
        if (mx === next) {
          x += sx;
          mx += Math.abs(tx);
          face = -sx;
        }
        if (my === next) {
          y += sy;
          my += Math.abs(ty);
          face = -sy * 2;
        }
        if (mz === next) {
          z += sz;
          mz += Math.abs(tz);
          face = -sz * 3;
        }
      }
    }
  if (ctx && img) ctx.putImageData(img, 0, 0);
  return {
    ctx,
    project,
    directions: walk
      ? '站立点朝 ' + c.heading + '，眼高 1.62 格。方块按占据格示意。'
      : '右轴 ' +
        [rx + hx, 0, rz + hz] +
        '，朝向 ' +
        [hx - rx, -1, hz - rz] +
        '。方块按占据格示意。',
    pick(u, v) {
      const i = hits[v * pixels + u]!,
        f = faces[v * pixels + u]!;
      if (i < 0) return;
      const j = Math.floor(i / h);
      return {
        at: [(j % 128) - 64, (i % h) + y0, Math.floor(j / 128) - 64],
        face: (f < 0 ? '-' : '+') + 'XYZ'[Math.abs(f) - 1],
        source: 'block',
      };
    },
  };
}

export function renderPlanView(map: PlanPreview, c: Camera, src?: Runs, sampler?: PlanSampler) {
  if (c.view === 'top' && src && sampler) return texturedTop(src, c, sampler);
  if (c.view === 'section' || c.view === 'walk' || c.view === 'iso') {
    if (!src) throw Error('当前无法取得实际方块，请用 top 查看冲突，修复后重取。');
    return c.view === 'section' ? section(src, c, sampler) : oblique(src, c, sampler);
  }
  return overview(map, c);
}
