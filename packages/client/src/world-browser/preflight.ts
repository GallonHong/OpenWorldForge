import { invoke } from '@tauri-apps/api/core';
import type { XYZ } from '../voxels';
import { brushState } from '../extraction';
import type { BrowserView, DesktopWorld } from './desktop';
import { extendEdges, intersection } from './edge-scope';
import {
  selectionSize,
  type ExtractionBox,
  type ExtractionSelection,
  type ObservedWindow,
} from './extraction';

type Candidate = {
  name: string;
  cells: number[];
  incomplete: boolean;
  reasons: string[];
  parent: string | null;
};
export type Marker = { at: XYZ; reason: string };
export type Outline = {
  name: string;
  count: number;
  box: ExtractionBox;
  notes: string[];
  incomplete: boolean;
  adjustment?: ExtractionSelection;
  restricted?: number;
  label: string;
  reason?: string;
};
export type Inspection = {
  blocked: Marker[];
  items: Outline[];
  total: number;
  note?: string;
};
const axes = [0, 1, 2] as const;
// Only the live preflight result may request more context. No selection,
// bookmark or persisted candidate carries this reference across sessions.
const probes = new WeakMap<
  Outline,
  { scope: ExtractionSelection; data: ObservedWindow; view?: BrowserView }
>();
export async function expandScope(
  reader: Pick<DesktopWorld, 'observe'>,
  view: BrowserView,
  scope: ExtractionSelection,
  item: Outline,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const probe = probes.get(item);
  if (
    !probe ||
    probe.scope !== scope ||
    (probe.view && probe.view !== view) ||
    !item.adjustment ||
    !item.incomplete
  )
    throw Error('预检范围已变化，请重新检查边界。');
  return extendEdges(reader, view, scope, item.box, probe.data, signal);
}
function contains([a, b]: ExtractionBox, p: XYZ) {
  return axes.every((i) => p[i] >= a[i] && p[i] <= b[i]);
}
// Only return advisory coordinates. Neither this result nor the observed copy
// carries a source fingerprint or a capability to save an asset.
export function describeObservation(
  data: ObservedWindow,
  scope: ExtractionSelection,
  candidates: Candidate[],
  view?: BrowserView,
): Inspection {
  const [sx, sy, sz] = data.size;
  const point = (i: number): XYZ => {
    if (!Number.isInteger(i) || i < 0 || i >= sx * sy * sz) throw Error('预检候选超出窗口');
    return [
      data.min[0] + (i % sx),
      data.min[1] + Math.floor(i / (sx * sz)),
      data.min[2] + (Math.floor(i / sx) % sz),
    ];
  };
  const blocked = data.blocked.map(([slot, reason]) => ({ at: point(slot), reason }));
  const restricted = (data.restricted ?? []).map(([slot, reason]) => ({ at: point(slot), reason }));
  const restrictedSlots = new Set(data.restricted?.map(([slot]) => slot));
  const known = new Set(data.cells.filter(([, id]) => id !== 0).map(([i]) => i));
  const [a, b] = scope.bounds;
  const items: Outline[] = [];
  for (const row of candidates) {
    if (!row.cells.length) continue;
    const lo: XYZ = [...b],
      hi: XYZ = [...a];
    let restrictedCount = 0;
    for (const slot of row.cells) {
      if (restrictedSlots.has(slot)) restrictedCount++;
      if (!known.has(slot)) throw Error('预检包含未知或受阻的方块');
      const p = point(slot);
      for (const i of axes) {
        lo[i] = Math.min(lo[i], p[i]);
        hi[i] = Math.max(hi[i], p[i]);
      }
    }
    const sides: string[] = [];
    const margin = 2;
    const min = axes.map((i) => {
      if (row.incomplete && lo[i] === a[i]) {
        sides.push(['西', '下', '北'][i]!);
        return a[i] - margin;
      }
      return row.incomplete ? a[i] : Math.max(a[i], lo[i] - margin);
    }) as XYZ;
    const max = axes.map((i) => {
      if (row.incomplete && hi[i] === b[i]) {
        sides.push(['东', '上', '南'][i]!);
        return b[i] + margin;
      }
      return row.incomplete ? b[i] : Math.min(b[i], hi[i] + margin);
    }) as XYZ;
    // Keep a one-cell known moat. Only shrink the outer context on the side
    // actually containing the blocker. Never punch a hole through an object.
    if (!row.incomplete)
      for (const m of blocked) {
        if (!contains([min, max], m.at)) continue;
        for (const i of axes) {
          if (m.at[i] < lo[i] - 1) {
            min[i] = lo[i] - 1;
            break;
          }
          if (m.at[i] > hi[i] + 1) {
            max[i] = hi[i] + 1;
            break;
          }
        }
      }
    const bounds: ExtractionBox = [min, max];
    const note: Outline = {
      name: row.name,
      count: row.cells.length,
      ...(restrictedCount ? { restricted: restrictedCount } : {}),
      box: [lo, hi],
      notes: row.reasons,
      incomplete: row.incomplete,
      label: sides.length ? '向' + sides.join('、') + '补读边界' : '框回此栋',
    };
    if (row.parent) {
      note.reason = '子项需保留父级和共墙上下文，请从整栋进入工作台。';
    } else if (blocked.some((m) => contains(bounds, m.at))) {
      note.reason = '范围含不可迁移方块，请核对受阻位置。';
    } else if (row.incomplete && !sides.length) {
      note.reason = '主体靠近未观测格，请检查扣除范围或缺失区域。';
    } else if (!sides.length && axes.every((i) => min[i] === a[i] && max[i] === b[i])) {
      note.reason = '已在当前范围内，可按原范围核对。';
    } else {
      const subtract = scope.subtract
        .map((box) => intersection(box, bounds))
        .filter((s): s is ExtractionBox => !!s);
      const adjustment = { ...scope, bounds, subtract };
      try {
        selectionSize(adjustment);
        note.adjustment = adjustment;
        if (row.incomplete) probes.set(note, { scope, data, view });
      } catch {
        note.reason = '建议范围超过单次提取预算，请分片复核或分层检查。';
      }
    }
    items.push(note);
  }
  items.sort(
    (l, r) =>
      Number(!l.adjustment) - Number(!r.adjustment) ||
      Number(l.incomplete) - Number(r.incomplete) ||
      r.count - l.count,
  );
  return { blocked: [...blocked, ...restricted], items, total: candidates.length };
}

let generationClock = 0;
export async function inspectionRequest<T>(
  command: 'inspect_observation' | 'inspect_district',
  payload: Record<string, unknown>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  const generation = (generationClock = Math.max(Date.now() * 1000, generationClock + 1));
  const cancel = () => {
    void invoke('cancel_observation', { generation }).catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const result = await invoke<T>(command, { ...payload, generation });
    signal.throwIfAborted();
    if (generation !== generationClock) throw Error('预检结果已过期，请重新检查。');
    return result;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export async function inspectColumns(
  data: ObservedWindow,
  scope: ExtractionSelection,
  signal: AbortSignal,
  view?: BrowserView,
): Promise<Inspection> {
  signal.throwIfAborted();
  if (!data.cells.some(([, id]) => id))
    return { ...describeObservation(data, scope, []), note: '没有可供识别的实心方块。' };
  let rows: Candidate[];
  try {
    const result = await inspectionRequest<{ candidates: Candidate[] }>(
      'inspect_observation',
      {
        input: {
          min: data.min,
          size: data.size,
          cells: data.cells,
          palette: data.palette.map(brushState),
        },
      },
      signal,
    );
    rows = result.candidates;
  } catch (e) {
    signal.throwIfAborted();
    if (!data.blocked.length && !data.restricted?.length) throw e;
    return { ...describeObservation(data, scope, []), note: '本次只定位了受阻方块。' + String(e) };
  }
  signal.throwIfAborted();
  return describeObservation(data, scope, rows, view);
}
