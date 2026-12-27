// A preflight may widen an explicitly chosen extraction before a grant is
// created. A live mask, its revision and its coordinates never migrate.
import type { XYZ } from '../voxels';
import { brushState, pos } from '../extraction';
import type { BrowserView, DesktopWorld } from './desktop';
import {
  selectionSize,
  type ExtractionSelection,
  type ObservedWindow,
  type ExtractionBox,
} from './extraction';
import { snapshot, matches } from './edge-scope';
import { inspectionRequest } from './preflight';

type Body = {
  kind: string;
  parent: string | null;
  cells: number[];
  incomplete: boolean;
  floors?: number;
};
type Probe = (raw: ObservedWindow, signal: AbortSignal) => Promise<Body[]>;
const infer: Probe = async ({ min, size, cells, palette }, signal) =>
  (
    await inspectionRequest<{ candidates: Body[] }>(
      'inspect_observation',
      { input: { min, size, cells, palette: palette.map(brushState) } },
      signal,
    )
  ).candidates;
const axes = [0, 1, 2] as const;
const label = ['西', '东', '下', '上', '北', '南'];
type Track = {
  slots: Set<string>;
  faces: number[];
  score: number;
  incomplete: boolean;
  coverage: number;
};

function identify(raw: ObservedWindow, bodies: Body[], center: XYZ, prior?: Track) {
  const solid = new Set(raw.cells.filter(([, id]) => id > 0).map(([i]) => i));
  const { size, min } = raw;
  const tracks: Track[] = [];
  for (const body of bodies) {
    if (body.parent || body.kind !== 'building' || !body.cells.length) continue;
    const lo: XYZ = [...size],
      hi: XYZ = [0, 0, 0],
      faces = [0, 0, 0, 0, 0, 0];
    const slots = new Set<string>();
    let overlap = 0,
      near = Infinity;
    for (const s of body.cells) {
      if (!solid.has(s)) throw Error('预检候选引用了未知方块');
      const p = pos(s, size, min),
        key = p.join(',');
      if (slots.has(key)) throw Error('预检候选含重复格');
      slots.add(key);
      if (prior?.slots.has(key)) overlap++;
      near = Math.min(near, Math.hypot(p[0] - center[0], p[2] - center[2]));
      for (const a of axes) {
        const q = p[a] - min[a];
        lo[a] = Math.min(lo[a], q);
        hi[a] = Math.max(hi[a], q);
        if (!q) faces[a * 2]!++;
        if (q === size[a] - 1) faces[a * 2 + 1]!++;
      }
    }
    const dims = axes.map((a) => hi[a] - lo[a] + 1) as XYZ;
    if (Math.min(...dims) < 3 || near > Math.max(3, Math.min(size[0], size[2]) * 0.18)) continue;
    const distance = Math.hypot(
      ...([0, 2] as const).map((a) => ((lo[a] + hi[a]) / 2 + min[a] - center[a]) / size[a]),
    );
    const coverage = prior ? overlap / prior.slots.size : 1;
    // Suppress a neighbouring wall, or a different full tower revealed by
    // the new margin. Track actual shared members, never scan ordinals.
    if (prior && (coverage < 0.45 || (body.cells.length > prior.slots.size * 4 && coverage < 0.9)))
      continue;
    const score =
      coverage * 3 -
      distance * 2 -
      near / Math.min(size[0], size[2]) +
      Math.min(1, Math.log2(body.cells.length) / 12) * 0.25 +
      (body.incomplete ? 0 : 0.2) -
      // A speculative inner room must not hide the clipped outer wall.
      (body.floors === 1 ? 0.25 : 0);
    tracks.push({ slots, faces, score, incomplete: body.incomplete, coverage });
  }
  return tracks.sort((a, b) => b.score - a.score)[0];
}

export function grow(
  scope: ExtractionSelection,
  faces: number[],
  stride: number,
  limits?: { min: XYZ; max: XYZ },
) {
  const bounds: ExtractionBox = [[...scope.bounds[0]], [...scope.bounds[1]]];
  // Satisfy as many touched faces as possible. First give each one a
  // single cell; near budget, prioritize the largest actual contacts.
  const order = faces
    .map((count, i) => ({ count, i }))
    .filter((f) => f.count > 0)
    .sort((a, b) => b.count - a.count);
  const sides = new Set<number>();
  for (let n = 0; n < stride; n++)
    for (const { i } of order) {
      const axis = axes[Math.floor(i / 2)]!,
        side = i % 2 ? 1 : 0,
        delta = side ? 1 : -1;
      if (limits && bounds[side][axis] === (side ? limits.max : limits.min)[axis]) continue;
      bounds[side][axis] += delta;
      try {
        selectionSize({ ...scope, bounds });
        sides.add(i);
      } catch {
        bounds[side][axis] -= delta;
      }
    }
  return { selection: { ...scope, bounds }, sides: [...sides] };
}

export async function autoScope(
  reader: Pick<DesktopWorld, 'observe'>,
  view: BrowserView,
  scope: ExtractionSelection,
  signal: AbortSignal,
  scan: Probe = infer,
): Promise<{ selection: ExtractionSelection; rounds: number; reason: string }> {
  selectionSize(scope);
  const center = axes.map((k) => (scope.bounds[0][k] + scope.bounds[1][k]) / 2) as XYZ;
  let selection = scope,
    rounds = 0,
    prior: Track | undefined,
    original: ReturnType<typeof snapshot> | undefined,
    previous: ReturnType<typeof snapshot> | undefined;
  const directions = new Set<number>();
  const finish = (note: string) => ({
    selection,
    rounds,
    reason:
      (rounds
        ? '已向' + [...directions].map((i) => label[i]).join('、') + '补读 ' + rounds + ' 轮。'
        : '') + note,
  });
  for (const stride of [3, 5, 8, 0]) {
    signal.throwIfAborted();
    let data: ObservedWindow;
    try {
      data = await reader.observe(view, selection, signal);
    } catch (e) {
      signal.throwIfAborted();
      if (!previous) throw e;
      return { selection: scope, rounds: 0, reason: '扩框读取失败，已保留原框。' + String(e) };
    }
    signal.throwIfAborted();
    const sample = snapshot(data, selection);
    original ??= sample;
    if (previous) {
      try {
        matches(sample, previous);
      } catch {
        // A larger box can expose a paired entity / migration constraint
        // invisible in the original. Reject the whole expansion. Only
        // return to the starting box if a fresh observation still matches.
        const restored = await reader.observe(view, scope, signal);
        signal.throwIfAborted();
        matches(original, snapshot(restored, scope));
        return {
          selection: scope,
          rounds: 0,
          reason: '扩框前后存在方块或迁移限制差异，已放弃扩框并重新核实原框。',
        };
      }
    }
    if (data.blocked.length) {
      return {
        selection: scope,
        rounds: 0,
        reason: '范围含无法读取的方块，保留原框并按原模式核对。',
      };
    }
    const bodies = await scan(data, signal);
    signal.throwIfAborted();
    const target = identify(data, bodies, center, prior);
    if (!target) {
      return {
        selection: scope,
        rounds: 0,
        reason: prior
          ? '补读后主体对应不明确，保留原框。'
          : '未找到靠近框选中心的独立主体，保留原框。',
      };
    }
    if (!target.incomplete) return finish('主体未截断，请核对归属。');
    if (!target.faces.some(Boolean)) return finish('缺口在选区内部，请检查扣除与缺失区域。');
    if (!stride) return finish('仍触边，请分片或重新框选。');
    const next = grow(selection, target.faces, stride);
    if (!next.sides.length) return finish('已到单件预算，请改用街区分析。');
    next.sides.forEach((i) => directions.add(i));
    rounds++;
    prior = target;
    previous = sample;
    selection = next.selection;
  }
  throw Error('扩框中断');
}
