// Benchmark records refer only to slots in this immutable snapshot. A manual
// mask is built here from gestures, never from recognition proposals.
export type Timing = {
  activeMs: number;
  pausedMs: number;
  edits: number;
  undo: number;
  redo: number;
};
export type Exposure = 'blind' | 'practice' | 'unknown';
export type ManualReference = {
  exposure?: Exposure;
  schema: 'owf-manual-reference-v1';
  snapshotDigest: string;
  kind: 'manual';
  slots: number[];
  shared: number[];
  excluded: number[];
  timing: Timing;
};
type Metric = { tp: number; fp: number; fn: number; iou: number | null };
export type BenchmarkRequest = {
  reference?: ManualReference;
  assisted?: { candidateId: string; timing: Timing };
};
export type PinCounts = { positive: number; negative: number; shared: number; total: number };
export type PointStep = PinCounts & {
  step: number;
  source: 'automatic' | 'human';
  geometry: Metric;
  sharedScore: Metric;
  excludedHits: number;
};
export type BenchmarkReply = {
  pointCurve?: PointStep[];
  basename?: string;
  reference?: ManualReference;
  assisted?: {
    candidateId: string;
    timing: Timing;
    slots: number[];
    shared: number[];
    pins?: PinCounts;
  };
  score?: { geometry: Metric; shared: Metric; excludedHits: number; savedMs: number };
};
export type Mark = 'member' | 'shared' | 'excluded';
export type Paint = Mark | 'remove';
export type BrushInput = {
  marks: ReadonlyMap<number, Mark>;
  apply: (ids: Iterable<number>) => void;
};
export const brushTint = { member: 0x36baff, shared: 0xffbc4a, excluded: 0xd79aff };

type Change = [number, Mark | undefined];
type Step = { before: Change[]; after: Mark | undefined };
export class ManualMask {
  marks = new Map<number, Mark>();
  private past: Step[] = [];
  private future: Step[] = [];
  private steps = 0;
  constructor(private readonly known: ReadonlySet<number>) {}
  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
  paint(ids: Iterable<number>, tool: Paint) {
    const before: Change[] = [];
    const after = tool === 'remove' ? undefined : tool;
    for (const id of new Set(ids)) {
      if (this.known.has(id) && this.marks.get(id) !== after) before.push([id, this.marks.get(id)]);
    }
    if (!before.length) return false;
    this.future = [];
    this.apply({ before, after });
    return true;
  }
  private apply(step: Step) {
    const next = new Map(this.marks);
    for (const [id] of step.before)
      if (step.after) next.set(id, step.after);
      else next.delete(id);
    this.marks = next;
    this.past.push(step);
    this.steps += step.before.length;
    // Bound retained undo memory, never truncate the final mask.
    while (this.past.length > 128 || this.steps > 524288) {
      this.steps -= this.past.shift()!.before.length;
    }
  }
  undo() {
    const step = this.past.pop();
    if (!step) return false;
    this.steps -= step.before.length;
    const next = new Map(this.marks);
    for (const [id, mark] of step.before)
      if (mark) next.set(id, mark);
      else next.delete(id);
    this.marks = next;
    this.future.push(step);
    return true;
  }
  redo() {
    const step = this.future.pop();
    if (!step) return false;
    this.apply(step);
    return true;
  }
  result() {
    const slots: number[] = [],
      shared: number[] = [],
      excluded: number[] = [];
    for (const [id, mark] of this.marks) {
      if (mark === 'excluded') excluded.push(id);
      else {
        slots.push(id);
        if (mark === 'shared') shared.push(id);
      }
    }
    return { slots, shared, excluded };
  }
}

export class TrialClock {
  private readonly start: number;
  private pausedAt?: number;
  private pausedTotal = 0;
  private counts = { edits: 0, undo: 0, redo: 0 };
  constructor(private readonly now = () => performance.now()) {
    this.start = now();
  }
  get paused() {
    return this.pausedAt !== undefined;
  }
  pause() {
    this.pausedAt ??= this.now();
  }
  resume() {
    if (this.pausedAt !== undefined) {
      this.pausedTotal += this.now() - this.pausedAt;
      this.pausedAt = undefined;
    }
  }
  record(field: 'edits' | 'undo' | 'redo') {
    if (!this.paused) this.counts[field]++;
  }
  read(): Timing {
    const now = this.now();
    const elapsed = Math.round(now - this.start);
    const pausedMs = Math.round(
      this.pausedTotal + (this.pausedAt === undefined ? 0 : now - this.pausedAt),
    );
    return { ...this.counts, activeMs: elapsed - pausedMs, pausedMs };
  }
}

type MemberSet = { id: string; cells: readonly number[]; guidance?: { shared: readonly number[] } };
export function correction(op: string, before: MemberSet[], after: MemberSet[]) {
  if (op === 'undo' || op === 'redo') return op;
  if (op === 'scan' || op === 'confirm') return;
  const byId = new Map(before.map((c) => [c.id, c]));
  if (
    before.length !== after.length ||
    after.some((c) => {
      const old = byId.get(c.id);
      if (!old || old.cells.length !== c.cells.length || old.cells.some((v, i) => v !== c.cells[i]))
        return true;
      const shared = old.guidance?.shared ?? [],
        current = c.guidance?.shared ?? [];
      return shared.length !== current.length || shared.some((id) => !current.includes(id));
    })
  )
    return 'edits' as const;
}

// In-memory only. Reopening an already revealed snapshot in the blind UI
// does not make a new manual run on that snapshot an independent blind trial.
export class ExposureHistory {
  private seen = new Set<string>();
  reveal(digest: string) {
    if (digest) this.seen.add(digest);
  }
  classify(blindEntry: boolean, digest: string): 'blind' | 'practice' {
    return blindEntry && digest && !this.seen.has(digest) ? 'blind' : 'practice';
  }
}

export function iouChange(previous: number | null | undefined, current: number | null) {
  if (previous == null || current == null) return '—';
  if (previous === current) return '持平';
  const distance = Math.abs(current - previous) * 100;
  return (current > previous ? '↑ ' : '↓ ') + (distance < 0.05 ? '<0.1' : distance.toFixed(1));
}

export function parseReference(text: string, digest: string): ManualReference {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw Error('无法读取参考 JSON');
  }
  const wrapper = parsed?.schema === 'owf-benchmark-v1';
  const value = wrapper ? parsed.reference : parsed;
  if (!value || value.kind !== 'manual' || value.schema !== 'owf-manual-reference-v1')
    throw Error('请选择人工参考文件，程序结果不能作为人工参考');
  if (value.snapshotDigest !== digest || (wrapper && parsed.snapshotDigest !== digest))
    throw Error('参考对应其他选区或内容已变化');
  const { slots, shared, excluded, timing, exposure = 'unknown' } = value;
  if (exposure !== 'blind' && exposure !== 'practice' && exposure !== 'unknown')
    throw Error('人工参考的查看状态无效');
  if (
    ![slots, shared, excluded].every(
      (ids) => Array.isArray(ids) && ids.length <= 65536 && ids.every(Number.isSafeInteger),
    ) ||
    ![timing?.activeMs, timing?.pausedMs, timing?.edits, timing?.undo, timing?.redo].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    !slots.length ||
    !timing.edits ||
    !timing.activeMs
  )
    throw Error('人工参考格式或计时无效');
  // Only these fields may leave the file reader. Rust validates slot membership,
  // exclusions, shared ownership and the snapshot binding before use.
  const { activeMs, pausedMs, edits, undo, redo } = timing;
  return {
    schema: value.schema,
    kind: value.kind,
    exposure,
    snapshotDigest: digest,
    slots,
    shared,
    excluded,
    timing: { activeMs, pausedMs, edits, undo, redo },
  };
}
