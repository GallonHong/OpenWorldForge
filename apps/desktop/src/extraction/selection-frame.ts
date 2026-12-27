import type { XYZ } from '@owf/client';
import {
  brushState,
  pos,
  slot,
  sourceBlocks,
  type Snapshot,
} from '../../../../packages/client/src/extraction';
import {
  selectionSize,
  validateObservation,
  type ExtractionBox,
  type ObservedWindow,
} from '../../../../packages/client/src/world-browser/extraction';
import { grow } from '../../../../packages/client/src/world-browser/auto-scope';
import { matches, snapshot } from '../../../../packages/client/src/world-browser/edge-scope';
import { inspectionRequest } from '../../../../packages/client/src/world-browser/preflight';
import type { SmartCandidate } from './SmartJob';

export type SelectionMode =
  | 'building'
  | 'object'
  | 'positive'
  | 'negative'
  | 'shared'
  | 'erase'
  | 'single'
  | 'visible'
  | 'volume';
export type Limits = { min: XYZ; max: XYZ };
export type Reader = (bounds: ExtractionBox, signal: AbortSignal) => Promise<Snapshot>;
export type SelectionDraft = {
  local?: boolean;
  target?: { kind: 'building' | 'object'; at: XYZ };
  positive: XYZ[];
  negative: XYZ[];
  shared: XYZ[];
  include: XYZ[];
  exclude: XYZ[];
};
export type Frame = {
  src: Snapshot;
  draft: SelectionDraft;
  item: SmartCandidate;
  sharedReview?: number[];
  bounds: ExtractionBox;
};
export const emptyDraft = (): SelectionDraft => ({
  positive: [],
  negative: [],
  shared: [],
  include: [],
  exclude: [],
});
const axes = [0, 1, 2] as const;
const pinTypes = ['positive', 'negative', 'shared'] as const;
export const key = (p: XYZ) => p.join(',');
export const inside = (p: XYZ, [a, b]: ExtractionBox) =>
  axes.every((i) => Number.isInteger(p[i]) && p[i] >= a[i] && p[i] <= b[i]);
export const frameBounds = (s: Pick<Snapshot, 'min' | 'size'>): ExtractionBox => [
  s.min,
  axes.map((i) => s.min[i] + s.size[i] - 1) as XYZ,
];
const unavailable = new WeakMap<Snapshot, Map<number, string>>();

export function fromObservation(
  raw: ObservedWindow,
  source: Snapshot['source'],
  fingerprint: string,
  dataVersion?: number,
): Snapshot {
  validateObservation(raw, {
    bounds: frameBounds(raw),
    subtract: [],
    mode: raw.mode,
    geometry: raw.geometry,
  });
  const { blocked, ...known } = raw;
  const src = {
    ...known,
    source,
    fingerprint,
    dataVersion: dataVersion ?? raw.dataVersion,
    holes: [...raw.holes, ...blocked.map(([i]) => i)],
  };
  unavailable.set(src, new Map(blocked));
  return src;
}

export function selectBounds(
  points: XYZ[],
  mode: SelectionMode,
  previous?: ExtractionBox,
  limits?: Limits,
) {
  if (!points.length || points.length > 65536) throw Error('请在 65,536 格以内选择实心方块');
  if (previous && points.every((at) => inside(at, previous))) return previous;
  const lo: XYZ = [...points[0]!],
    hi: XYZ = [...lo];
  for (const p of points) {
    if (limits && !inside(p, [limits.min, limits.max])) throw Error('选中方块超出当前工程范围');
    for (const i of axes) {
      lo[i] = Math.min(lo[i], p[i]);
      hi[i] = Math.max(hi[i], p[i]);
    }
  }
  const bounds: ExtractionBox = [lo, hi];
  selectionSize({ bounds, subtract: [] });
  const touched = [1, 1, 1, 1, 1, 1];
  if (previous)
    for (const i of axes) {
      if (lo[i] >= previous[0][i]) touched[2 * i] = 0;
      if (hi[i] <= previous[1][i]) touched[2 * i + 1] = 0;
      lo[i] = Math.min(lo[i], previous[0][i]);
      hi[i] = Math.max(hi[i], previous[1][i]);
    }
  const scope = { bounds, subtract: [] };
  selectionSize(scope);
  const margin =
    mode === 'building' || (mode === 'positive' && !previous) ? 13 : mode === 'object' ? 7 : 2;
  return grow(scope, touched, margin, limits).selection.bounds;
}

// Marker ownership lives in world space. A new observation can change every
// source slot, including the strides in Y and Z.
export function editDraft(
  d: SelectionDraft,
  mode: SelectionMode,
  points: XYZ[],
  subtract = false,
): SelectionDraft {
  const first = points[0];
  if (!first) throw Error('未选中实心方块');
  if (mode === 'building' || mode === 'object')
    return { ...emptyDraft(), target: { kind: mode, at: first } };
  if (mode === 'visible' || mode === 'volume' || mode === 'single') {
    const plus = new Map(d.include.map((p) => [key(p), p])),
      minus = new Map(d.exclude.map((p) => [key(p), p]));
    for (const p of points) {
      (subtract ? plus : minus).delete(key(p));
      (subtract ? minus : plus).set(key(p), p);
    }
    return { ...d, local: false, include: [...plus.values()], exclude: [...minus.values()] };
  }
  const result = { ...d, local: false };
  // The first negative or shared point can use a previously clicked object
  // as its explicit positive seed. Never guess one from manual cells.
  if (!result.positive.length && d.target && (mode === 'negative' || mode === 'shared'))
    result.positive = [d.target.at];
  const role = pinTypes.find((type) => result[type].some((p) => key(p) === key(first)));
  if (role === mode) throw Error('已有此标记，切换类型或使用删点');
  if (!role && mode === 'erase') throw Error('这里没有可移除的点');
  if (role) result[role] = result[role].filter((p) => key(p) !== key(first));
  if (mode !== 'erase') result[mode] = [...result[mode], first];
  if (!result.positive.length && (result.negative.length || result.shared.length))
    throw Error('请先保留至少一个主体正点');
  if (result.positive.length + result.negative.length + result.shared.length > 64)
    throw Error('最多 64 个标记，请先删点');
  return result;
}

export function boxSolids(src: Snapshot, bounds: ExtractionBox) {
  selectionSize({ bounds, subtract: [] });
  const frame = frameBounds(src);
  if (bounds.some((p) => !inside(p, frame))) throw Error('框选超出当前观察范围');
  const cells = new Map(src.cells),
    result: XYZ[] = [];
  const [lo, hi] = bounds;
  for (let y = lo[1]; y <= hi[1]; y++)
    for (let z = lo[2]; z <= hi[2]; z++)
      for (let x = lo[0]; x <= hi[0]; x++) {
        const p: XYZ = [x, y, z],
          i = slot(p, src.size, src.min),
          v = cells.get(i);
        if (v === undefined)
          throw Error(key(p) + ' · ' + (unavailable.get(src)?.get(i) ?? '未读到方块，请缩小框选'));
        if (v !== 0) result.push(p);
      }
  return result;
}

export function maskAction(src: Snapshot, d: SelectionDraft) {
  const bounds = frameBounds(src),
    solids = new Map(src.cells);
  const index = (at: XYZ) => {
    if (!inside(at, bounds)) throw Error(key(at) + ' 超出观察范围，请扩大选框');
    const i = slot(at, src.size, src.min);
    if (!solids.get(i))
      throw Error(key(at) + ' · ' + (unavailable.get(src)?.get(i) ?? '未读到实心方块，请换点'));
    return i;
  };
  return {
    op: 'mask',
    slots: d.positive.map(index),
    negative: d.negative.map(index),
    shared: d.shared.map(index),
    mask: {
      local: !!d.local,
      include: d.include.map(index),
      exclude: d.exclude.map(index),
      target: d.target ? { [d.target.kind]: index(d.target.at) } : undefined,
    },
  };
}

export async function previewSelection(
  src: Snapshot,
  draft: SelectionDraft,
  signal: AbortSignal,
  confirm = false,
): Promise<Frame> {
  const { min, size, cells, palette } = src;
  const { candidates, sharedReview } = await inspectionRequest<{
    candidates: SmartCandidate[];
    sharedReview?: number[];
  }>(
    'inspect_observation',
    {
      input: { min, size, cells, palette: palette.map(brushState) },
      selection: maskAction(src, draft),
      confirmSelection: confirm,
    },
    signal,
  );
  const item = candidates[0];
  if (
    !item ||
    candidates.length !== 1 ||
    !item.cells.length ||
    !item.manual ||
    (confirm && (item.incomplete || item.reasons.length))
  )
    throw Error('选区结果无效，请重新核对');
  return { src, draft, item, sharedReview, bounds: frameBounds(src) };
}

export function assertOverlap(a: Snapshot, b: Snapshot) {
  if (
    a.source.platform !== b.source.platform ||
    a.source.dimension !== b.source.dimension ||
    a.mode !== b.mode ||
    a.geometry !== b.geometry ||
    a.dataVersion !== b.dataVersion
  )
    throw Error('来源或提取模式已变化，请重新选取');
  const capture = (src: Snapshot) => {
    const blocked = unavailable.get(src);
    const data = {
      ...src,
      blocked: [...(blocked ?? [])],
      holes: src.holes.filter((i) => !blocked?.has(i)),
    };
    return snapshot(data, {
      bounds: frameBounds(src),
      subtract: [],
      geometry: src.geometry,
      mode: src.mode,
    });
  };
  matches(capture(a), capture(b));
  const extras = (s: Snapshot, other: Snapshot) => {
    const bounds = frameBounds(other),
      at = (i: number) => pos(i, s.size, s.min);
    return [s.entities, s.stripped, s.entityTypes, s.entityVersions, s.entityPairs].map(
      (rows, k) =>
        rows
          ?.filter(([i]) => inside(at(i), bounds))
          .map(([i, v]) => JSON.stringify([at(i), k === 4 ? at(Number(v)) : v]))
          .sort() ?? [],
    );
  };
  if (JSON.stringify(extras(a, b)) !== JSON.stringify(extras(b, a)))
    throw Error('重叠区域的方块实体或保护信息已变化，请重新选择');
}

export async function readFrame(
  reader: Reader,
  bounds: ExtractionBox,
  signal: AbortSignal,
  old?: Snapshot,
) {
  signal.throwIfAborted();
  const size = selectionSize({ bounds, subtract: [] });
  const src = await reader(bounds, signal);
  signal.throwIfAborted();
  if (key(src.min) !== key(bounds[0]) || key(src.size) !== key(size))
    throw Error('返回的观察范围与请求不一致');
  sourceBlocks(src);
  if (old) assertOverlap(old, src);
  return src;
}

// A picked solid at Y=70 can have no section below Y=64. A failed
// request for the optional 13-cell context must not discard that solid.
// Only trim *extra* pages. Never trim a previous frame or any user corner,
// retry an identity mismatch or turn an unknown section into known air.
export async function readContext(
  reader: Reader,
  bounds: ExtractionBox,
  points: XYZ[],
  signal: AbortSignal,
  old?: Snapshot,
) {
  const required: ExtractionBox = old ? frameBounds(old) : [[...points[0]!], [...points[0]!]];
  const lo: XYZ = [...required[0]],
    hi: XYZ = [...required[1]];
  for (const at of points)
    for (const i of axes) {
      lo[i] = Math.min(lo[i], at[i]);
      hi[i] = Math.max(hi[i], at[i]);
    }
  const attempts = new Set<string>();
  let failure: unknown;
  for (const trim of [[], [1], [0, 2], [0, 1, 2]] as number[][]) {
    const a: XYZ = [...bounds[0]],
      b: XYZ = [...bounds[1]];
    for (const axis of trim) {
      a[axis] = Math.max(a[axis]!, 16 * Math.floor(lo[axis]! / 16));
      b[axis] = Math.min(b[axis]!, 16 * Math.floor(hi[axis]! / 16) + 15);
    }
    const stamp = key(a) + '>' + key(b);
    if (
      attempts.has(stamp) ||
      (trim.length && old && stamp === key(required[0]) + '>' + key(required[1]))
    )
      continue;
    attempts.add(stamp);
    try {
      return await readFrame(reader, [a, b], signal, old);
    } catch (error) {
      signal.throwIfAborted();
      if (!/未载入或损坏的页|街区补读失败（区块|选区区块未载入/.test(String(error))) throw error;
      failure ??= error;
    }
  }
  throw failure ?? Error('当前已到可读页边界');
}

export function selectedWorld(frame: Frame) {
  return frame.item.cells.map((i) => pos(i, frame.src.size, frame.src.min));
}
export function trackTarget(a: Frame, b: Frame) {
  const previous = new Set(selectedWorld(a).map(key));
  const next = selectedWorld(b);
  const overlap = next.filter((p) => previous.has(key(p))).length / previous.size;
  // An extension must not silently absorb an already observed neighbouring
  // structure. Allow boundary reclassification, but not a second interior.
  const absorbed = next.filter(
    (p) =>
      !previous.has(key(p)) &&
      p.every((v, i) => v > a.bounds[0][i]! + 1 && v < a.bounds[1][i]! - 1),
  ).length;
  if (
    absorbed > Math.max(8, previous.size * 0.2) ||
    overlap < 0.45 ||
    (b.item.cells.length > previous.size * 4 && overlap < 0.9)
  )
    throw Error('补读后主体差异过大，保留原选区，请增加正负点');
}

export async function widen(
  initial: Frame,
  reader: Reader,
  limits: Limits | undefined,
  signal: AbortSignal,
  progress: (v: string) => void,
  solve = previewSelection,
) {
  let stop: 'read' | 'budget' | undefined;
  let frame = initial,
    warning = '',
    rounds = 0;
  // Four additional probes, each checked against the same one-piece budget.
  for (const stride of [3, 5, 8, 12]) {
    if (!frame.item.incomplete) break;
    const faces = [0, 0, 0, 0, 0, 0];
    for (const p of selectedWorld(frame))
      for (const i of axes) {
        if (p[i] === frame.bounds[0][i]) faces[2 * i]!++;
        if (p[i] === frame.bounds[1][i]) faces[2 * i + 1]!++;
      }
    if (!faces.some(Boolean)) {
      warning = '主体接触未观测格，请补读缺失页或扣除受阻部分';
      break;
    }
    const { selection, sides } = grow(
      { bounds: frame.bounds, subtract: [] },
      faces,
      stride,
      limits,
    );
    if (!sides.length) {
      stop = 'budget';
      warning = limits ? '已读到文件边界或达到单件预算上限' : '已达到单件读取预算上限';
      break;
    }
    try {
      progress(
        '正在补读' +
          sides.map((i) => ['西', '东', '下', '上', '北', '南'][i]).join('、') +
          '侧 · ' +
          (rounds + 1) +
          '/4',
      );
      const src = await readContext(reader, selection.bounds, [], signal, frame.src);
      const next = await solve(src, frame.draft, signal);
      signal.throwIfAborted();
      trackTarget(frame, next);
      frame = next;
      rounds++;
    } catch (e) {
      signal.throwIfAborted();
      stop = 'read';
      warning =
        '补读' +
        sides.map((i) => ['西', '东', '下', '上', '北', '南'][i]).join('、') +
        '侧失败 · ' +
        (e instanceof Error ? e.message : String(e));
      break;
    }
  }
  if (!warning && frame.item.incomplete) warning = '已达到四轮补读上限，请核对后继续补读';
  return { frame, warning, rounds, stop };
}
