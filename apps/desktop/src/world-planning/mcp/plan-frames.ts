import type { JointBox, PlanPreview, XYZ } from '@owf/client';
import { placeInfo, tierNames } from '../town-map';
import { pixels, renderPlanView, views, type Camera, type Surface } from './plan-camera';
import type { Runs } from './plan-audit';

export type FrameArgs = {
  frameId?: string;
  x?: number;
  y?: number;
  view?: string;
  centerX?: number;
  centerZ?: number;
  sliceY?: number;
  span?: number;
  heading?: string;
  textOnly?: boolean;
  marker?: number;
};
type Marker = {
  number: number;
  objectId: string;
  entranceId?: string;
  use: string;
  at: XYZ;
  bounds: JointBox;
  issues: string[];
  actions: string[];
  pixel?: number[];
  effect?: string;
  regionId?: number;
  streetId?: string;
};
type Binding = { batchId: string; revision: number; previewId?: string };
const legends = {
  top: '地表与街区投影。青绿为接路，橙色为预留入口。',
  iso: '实际副本占据格轴测，异形块按整格显示。',
  section: '实际副本单层，透明处无实心面。',
  walk: '行人视点，使用实际副本占据格。选择空格作为眼位。',
  roads: '米白主街、浅灰邻里路、棕色小径、金色栈道。',
  trips: '规划估算。黄色为需求 0–5，橙色 6–20，红色 >20，重叠取较高值。',
  unreachable: '红色标出已报告的冲突，黄色为资料不足。未标记不保证可达。',
};
const effects: Record<string, string> = {
  direct: '#ffe85a',
  linked: '#51e8e4',
  protected: '#f890ba',
  review: '#e5d1ff',
};
const within = (n: number, min = -64, max = 63) => Number.isInteger(n) && n >= min && n <= max;
export function planCamera(args: FrameArgs, map: PlanPreview): Camera {
  const view = (args.view ?? 'top') as Camera['view'],
    heading = (args.heading ?? 'north') as Camera['heading'];
  if (!views.includes(view) || !['north', 'east', 'south', 'west'].includes(heading))
    throw Error('取景类型或朝向无效');
  const x = args.centerX ?? 0,
    z = args.centerZ ?? 0,
    span = args.span ?? (view === 'iso' ? 40 : 128);
  const level = args.sliceY ?? map.columns[(z + 64) * 128 + x + 64]?.[0] ?? 64;
  if (!within(x) || !within(z) || !within(span, 8, 128) || span % 2 || !within(level, -2048, 2048))
    throw Error('中心 X/Z 应为 -64 至 63，跨度为 8 至 128 的偶数，Y 应为 -2048 至 2048');
  if (view === 'section' && args.sliceY === undefined) throw Error('请指定剖面 sliceY');
  if (
    view === 'walk' &&
    (args.sliceY === undefined || args.centerX === undefined || args.centerZ === undefined)
  )
    throw Error('请指定行人脚下 centerX、centerZ 和 sliceY');
  return { view, x, z, span, level, heading };
}
function marks(map: PlanPreview, s: Surface, selected?: number) {
  const city = map.city,
    joint = city?.joint,
    markers: Marker[] = [];
  const add = (m: Omit<Marker, 'number' | 'pixel' | 'bounds'> & { bounds?: JointBox }) => {
    const pixel = s.project(m.at);
    if (!pixel) return;
    markers.push({ ...m, bounds: m.bounds ?? [m.at, m.at], pixel, number: markers.length + 1 });
  };
  for (const o of joint?.objects ?? []) {
    const issues = joint!.approvals.filter((a) => a.id === o.id).map((a) => a.reason);
    const actions =
      o.locked || (selected !== undefined && o.regionId !== selected)
        ? ['plan_observe']
        : ['plan_adjust', 'plan_relation'];
    const meta = {
      objectId: o.id,
      regionId: o.regionId,
      bounds: o.bounds,
      actions,
      issues,
      effect: o.locked ? 'protected' : joint!.affected.find((a) => a.id === o.id)?.effect,
    };
    for (const d of o.doors)
      add({
        ...meta,
        entranceId: d.id,
        use: o.use + '/' + d.purpose,
        at: d.at,
        streetId: d.streetId,
        issues: d.reserved ? [...issues, '预留门位，未证实可通行'] : issues,
      });
    if (!o.doors.length) add({ ...meta, use: o.use, at: o.origin });
  }
  for (const r of joint?.relations ?? [])
    if (r.at && r.status !== 'met')
      add({
        objectId: r.id,
        use: r.status,
        at: r.at,
        issues: [r.message],
        actions: ['plan_observe'],
      });
  for (const p of city?.places ?? [])
    add({
      objectId: p.lotId ?? p.kind + '-' + p.regionId,
      regionId: p.regionId,
      use: placeInfo[p.kind].name,
      at: p.at,
      issues: [],
      actions: ['plan_places'],
    });
  for (const r of city?.streets ?? []) {
    const at = r.points[Math.floor(r.points.length / 2)];
    if (!at) continue;
    const bounds: JointBox = [[...at], [...at]];
    for (const p of r.points)
      for (let k = 0; k < 3; k++) {
        bounds[0][k] = Math.min(bounds[0][k]!, p[k]!);
        bounds[1][k] = Math.max(bounds[1][k]!, p[k]!);
      }
    add({
      objectId: r.id,
      use: r.tier ? tierNames[r.tier] : '道路',
      at,
      bounds,
      issues: [],
      actions: ['plan_routes'],
      effect: r.manual ? 'protected' : undefined,
    });
  }
  for (const b of city?.buildings ?? []) {
    if (
      joint?.objects.some((o) => o.lotId === b.lotId) ||
      city?.places?.some((p) => p.lotId === b.lotId)
    )
      continue;
    add({
      objectId: b.lotId,
      use: b.assetId,
      at: b.entrance,
      issues: [],
      actions: ['plan_inspect'],
      bounds: [b.origin, b.origin.map((n, i) => n + b.size[i]! - 1) as XYZ],
    });
  }
  return markers;
}
function image(s: Surface, markers: Marker[]) {
  const ctx = s.ctx;
  if (!ctx) return;
  ctx.font = 'bold 11px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const used = new Set<string>();
  for (const m of markers) {
    const [x, y] = m.pixel as [number, number],
      key = x + ',' + y;
    if (used.has(key)) continue;
    used.add(key);
    const duplicates = markers.filter((p) => p.pixel![0] === x && p.pixel![1] === y).length;
    const label = m.number + (duplicates > 1 ? '+' : '');
    ctx.fillStyle = '#10202edd';
    ctx.fillRect(x - 9, y - 7, 19, 14);
    ctx.fillStyle = effects[m.effect ?? ''] ?? (m.issues.length ? '#ff9979' : '#ffffff');
    ctx.fillText(label, x, y, 18);
  }
  const uri = ctx.canvas.toDataURL('image/png');
  if (uri.startsWith('data:image/png;base64,') && uri.length <= 650000) return uri.split(',')[1];
}

export class PlanFrames {
  private active?: {
    frameId: string;
    binding: Binding;
    camera: Camera;
    surface: Surface;
    markers: Marker[];
  };
  get camera() {
    return this.active?.camera;
  }
  get frameId() {
    return this.active?.frameId;
  }
  clear() {
    this.active = undefined;
  }
  matching(b: Binding, id?: string) {
    const a = this.active;
    return a &&
      id === a.frameId &&
      a.binding.batchId === b.batchId &&
      a.binding.revision === b.revision &&
      a.binding.previewId === b.previewId
      ? a
      : undefined;
  }
  locate(binding: Binding, args: FrameArgs) {
    const a = this.matching(binding, args.frameId);
    if (!a)
      return {
        error: { code: 'STALE_FRAME', message: '画面已过期或与候选不符，请重新 plan_observe' },
      };
    const { x, y } = args;
    if (
      x === undefined ||
      y === undefined ||
      !within(x, 0, pixels - 1) ||
      !within(y, 0, pixels - 1)
    )
      return { error: { code: 'INVALID_PIXEL', message: '像素超出画面' } };
    const hit = a.surface.pick(x, y);
    const markers = a.markers.filter((m) => m.pixel![0] === x && m.pixel![1] === y);
    const ambiguous = markers.length > 1;
    return {
      frameId: a.frameId,
      hit: hit ?? null,
      markers,
      ambiguous,
      next: ambiguous ? '请按各标记的 at[1] 重取 section，勿凭投影选择入口。' : undefined,
    };
  }
  capture(
    binding: Binding,
    map: PlanPreview,
    camera: Camera,
    reason: string,
    textOnly: boolean,
    runs?: Runs,
    selected?: number,
  ) {
    const start = performance.now();
    const surface = renderPlanView(map, camera, runs),
      all = marks(map, surface, selected),
      markers = all.slice(0, 256);
    const frameId = crypto.randomUUID();
    this.active = { binding, frameId, camera, surface, markers: all };
    let pngBase64: string | undefined;
    if (!textOnly)
      try {
        pngBase64 = image(surface, markers);
      } catch {
        /* Encoding failure must preserve the text channel and hits. */
      }
    const { span, x, z, level, view, heading } = camera;
    const frame = {
      ...binding,
      previewId: binding.previewId ?? 'draft',
      frameId,
      view,
      reason,
      center: [x, level, z],
      span,
      heading,
      width: pixels,
      height: pixels,
      coordinateSystem: '独立草稿 XYZ，+X 东、+Y 上、+Z 南，像素左上原点，从 0 开始。',
      directions: surface.directions,
      range: [
        [x - span / 2, z - span / 2],
        [x + span / 2 - 1, z + span / 2 - 1],
      ],
      legend:
        legends[view] +
        ' 数字为标记，+ 表示重叠。黄为直接修改、青为联动、粉为保护、紫为复核。标记是位置投影，实心面请查 plan_locate。',
      markerCount: all.length,
      truncated: all.length > markers.length,
      image: pngBase64 ? 'png' : textOnly ? 'text' : 'unavailable',
      retry: pngBase64 ? undefined : '可用 plan_observe 重取，缩小 span 或改用 textOnly:true。',
    };
    const bytes = pngBase64
      ? Math.floor((pngBase64.length * 3) / 4) -
        (pngBase64.endsWith('==') ? 2 : pngBase64.endsWith('=') ? 1 : 0)
      : 0;
    return {
      frameId,
      frame,
      markers,
      pngBase64,
      frameCost: {
        pngBytes: bytes,
        elapsedMs: Math.round((performance.now() - start) * 10) / 10,
        contextChars: JSON.stringify({ frame, markers }).length,
      },
    };
  }
}
