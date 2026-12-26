import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  Box,
  Brush,
  Check,
  Clock3,
  Download,
  Hand,
  Minus,
  Pause,
  Play,
  Redo2,
  Share2,
  SkipForward,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { Dialog, ToolButton } from '@owf/ui';
import {
  ManualMask,
  ExposureHistory,
  iouChange,
  type PointStep,
  TrialClock,
  correction,
  parseReference,
  type Timing,
  type Paint,
  type ManualReference,
  type BenchmarkRequest,
  type BenchmarkReply,
} from '../../../../packages/client/src/extraction/benchmark';
import { SmartSurface } from './SmartSurface';
import { SmartGuide } from './SmartGuide';
import { explain, type SmartJob, type SmartCandidate } from './SmartJob';
import './benchmark.css';

type Phase = 'setup' | 'manual' | 'reference' | 'assisted' | 'result' | 'skipped';
type Trial = {
  phase: Phase;
  clock?: TrialClock;
  mask?: ManualMask;
  reference?: ManualReference;
  request?: BenchmarkRequest;
  report?: BenchmarkReply;
  skipped?: Timing;
  note?: string;
  basename?: string;
  error?: string;
  busy?: boolean;
};
const exposureHistory = new ExposureHistory();
const exposureLabels = { blind: '盲标', practice: '练习', unknown: '查看状态未知' };
const noOp = () => {};
const empty: SmartCandidate[] = [];
const points: number[] = [];
const seconds = (ms: number) => (ms / 1000).toFixed(2) + ' 秒';
const iou = (ratio: number | null) => (ratio === null ? '无共墙' : (100 * ratio).toFixed(1) + '%');
export function useBenchmark(job: SmartJob, blind: boolean, onClose: () => void) {
  const revealed = useRef(!blind);
  const [trial, set] = useState<Trial | null>(blind ? { phase: 'setup' } : null);
  const assisted = trial?.phase === 'assisted';
  const exposing = !trial || assisted;
  const digest = job.snapshotDigest;
  const revision = job.getSnapshot().revision;
  useLayoutEffect(() => {
    // A restored revision beyond the initial scan already includes a review,
    // even if this application was restarted since that review.
    if ((exposing && revision) || revision > 1) exposureHistory.reveal(digest);
  }, [exposing, digest, revision]);
  const exposure = exposureHistory.classify(!revealed.current && revision === 1, digest);
  const update = (patch: Partial<Trial>) => set((t) => (t ? { ...t, ...patch } : null));
  const [tool, select] = useState<Paint>('member');
  const [three, switchView] = useState(false);
  const clock = trial?.clock,
    mask = trial?.mask;
  const busy = !!trial?.busy || job.getSnapshot().busy;
  const paused = !!clock?.paused;
  const open = () => set({ phase: 'setup' });
  function start(manual: boolean) {
    select('member');
    switchView(false);
    if (manual) {
      const restricted = new Set(job.src.restricted?.map(([slot]) => slot));
      const allowed = new Set(job.blocks.map((b) => b.index).filter((id) => !restricted.has(id)));
      set({ phase: 'manual', mask: new ManualMask(allowed), clock: new TrialClock() });
    } else {
      revealed.current = true;
      set({ phase: 'assisted', clock: new TrialClock(), reference: trial?.reference });
    }
  }
  function togglePause() {
    if (!clock || busy) return;
    if (clock.paused) clock.resume();
    else clock.pause();
    update({});
  }
  useEffect(() => {
    if (!clock) return;
    const hide = () => {
      if (document.hidden) {
        clock.pause();
        set((t) => (t?.clock === clock ? { ...t } : t));
      }
    };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, [clock]);
  function paint(ids: Iterable<number>) {
    if (!clock || clock.paused || busy || !mask) return;
    if (mask.paint(ids, tool)) {
      clock.record('edits');
      update({ error: undefined });
    } else update({ error: '没有变化。只能标记可见且未受阻的实心格。' });
  }
  function undo(redo: boolean) {
    if (!clock || clock.paused || busy || !mask) return;
    if (redo ? mask.redo() : mask.undo()) {
      clock.record(redo ? 'redo' : 'undo');
      update({ error: undefined });
    }
  }
  function record(op: string, previous: SmartCandidate[], next: SmartCandidate[]) {
    if (!assisted || !clock) return;
    const key = correction(op, previous, next);
    if (key) {
      clock.record(key);
      update({});
    }
  }
  function skip() {
    if (!clock || busy) return;
    set({ phase: 'skipped', skipped: clock.read(), reference: trial?.reference });
  }
  async function run(fn: () => Promise<Trial>) {
    if (busy) return;
    update({ busy: true, error: undefined, note: undefined, basename: undefined });
    try {
      set(await fn());
    } catch (e) {
      update({ error: explain(e), busy: false });
    }
  }
  async function load(file: File) {
    await run(async () => {
      if (file.size > 4 * 1024 * 1024) throw Error('参考文件超过 4 MiB');
      const input = parseReference(await file.text(), job.snapshotDigest);
      const { reference } = await job.benchmark({ reference: input });
      if (!reference) throw Error('未能核验人工参考');
      return { phase: 'reference', reference, note: '已核验本地人工参考与当前快照' };
    });
  }
  function complete(candidateId?: string) {
    if (!clock || paused || busy) return;
    const timing = clock.read();
    void run(async () => {
      if (mask) {
        const input: ManualReference = {
          kind: 'manual',
          exposure,
          schema: 'owf-manual-reference-v1',
          snapshotDigest: job.snapshotDigest,
          ...mask.result(),
          timing,
        };
        const { reference } = await job.benchmark({ reference: input });
        if (!reference) throw Error('未能核验人工参考');
        return { phase: 'reference', reference };
      }
      if (!candidateId) throw Error('请选择一个完整候选');
      const request = { reference: trial?.reference, assisted: { candidateId, timing } };
      const report = await job.benchmark(request);
      if (!report.assisted || (trial?.reference && !report.score)) throw Error('评测结果不完整');
      return { phase: 'result', reference: trial?.reference, request, report };
    });
  }
  function save() {
    if (!trial || busy) return;
    void run(async () => {
      const { basename } = await job.benchmark(
        trial.request ?? { reference: trial.reference },
        true,
      );
      return {
        ...trial,
        busy: false,
        error: undefined,
        basename,
        note: '已在系统文档目录 OpenWorldForge/Benchmarks 新建 JSON 文件',
      };
    });
  }
  function close() {
    if (busy) return;
    if (clock) skip();
    else if (!revealed.current) onClose();
    else set(null);
  }
  return {
    trial,
    stopped: job.getSnapshot().stopped,
    blind: exposure === 'blind',
    exposure: trial?.reference ? (trial.reference.exposure ?? 'unknown') : exposure,
    open,
    start,
    close,
    paused,
    busy,
    assisted,
    paint,
    tool,
    select,
    three,
    switchView,
    record,
    togglePause,
    undo,
    complete,
    load,
    save,
    skip,
  };
}
type Controls = ReturnType<typeof useBenchmark>;
function Readout({ data }: { data: Timing }) {
  return (
    <span
      data-active-ms={data.activeMs}
      data-paused-ms={data.pausedMs}
      data-elapsed-ms={data.activeMs + data.pausedMs}
    >
      有效 {seconds(data.activeMs)} · 暂停 {seconds(data.pausedMs)} · 总计{' '}
      {seconds(data.activeMs + data.pausedMs)} · 改动 {data.edits} · 撤销 {data.undo} · 重做{' '}
      {data.redo}
    </span>
  );
}
function Timer({ clock }: { clock: TrialClock }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((i) => i + 1), 250);
    return () => window.clearInterval(timer);
  }, [clock]);
  return <Readout data={clock.read()} />;
}
export function BenchBar({
  control: c,
  active,
  blocked = false,
}: {
  control: Controls;
  active?: SmartCandidate;
  blocked?: boolean;
}) {
  const t = c.trial!;
  const tally = t.mask?.result() ?? t.reference;
  const timing = t.clock?.read() ?? t.skipped ?? t.report?.assisted?.timing ?? t.reference?.timing;
  const cannotFinish =
    c.busy ||
    c.paused ||
    (t.mask
      ? !tally?.slots.length
      : !active || blocked || active.incomplete || active.reasons.length > 0);
  return (
    <section
      className="benchmark-panel"
      data-phase={t.phase}
      data-exposure={c.exposure}
      data-paused={c.paused}
      data-members={tally?.slots.length ?? 0}
      data-shared={tally?.shared.length ?? 0}
      data-excluded={tally?.excluded.length ?? 0}
      data-edits={timing?.edits ?? 0}
      data-undo={timing?.undo ?? 0}
      data-redo={timing?.redo ?? 0}
    >
      <div className="smart-row">
        <Clock3 />
        <strong>
          {t.clock
            ? c.assisted
              ? '程序辅助'
              : c.blind
                ? '纯手工 · 盲标'
                : '纯手工 · 练习'
            : '单目标 · 本机对照'}
        </strong>
        {t.clock && <Timer clock={t.clock} />}
        <span className="smart-space" />
        {t.clock ? (
          <>
            <ToolButton
              icon={c.paused ? Play : Pause}
              label={c.paused ? '继续计时' : '暂停计时'}
              onClick={c.togglePause}
              disabled={c.busy}
            />
            <ToolButton icon={SkipForward} label="跳过本次" onClick={c.skip} disabled={c.busy} />
            <ToolButton
              icon={Check}
              label={t.mask ? '完成人工参考' : '完成辅助评测'}
              onClick={() => c.complete(active?.id)}
              disabled={cannotFinish}
              title={t.mask ? '完成当前目标的手工参考' : '选择一个完整、无受阻且已通过复核的对象'}
            />
          </>
        ) : (
          <ToolButton label="退出基准" icon={X} onClick={c.close} disabled={c.busy} />
        )}
      </div>
      {t.error && <p role="alert">{t.error}</p>}
    </section>
  );
}
const actions = {
  member: ['添加格', Brush],
  remove: ['扣除格', Minus],
  shared: ['标记共墙', Share2],
  excluded: ['标记排除', Hand],
} as const;
function ManualView({ control: c, job }: { control: Controls; job: SmartJob }) {
  const mask = c.trial!.mask!;
  const cells = useMemo(() => mask.result(), [mask, mask.marks]);
  const active = useMemo(
    () =>
      cells.slots.length
        ? {
            id: 'reference',
            kind: 'building' as const,
            name: '手工参考',
            manual: true,
            incomplete: false,
            parent: null,
            reasons: [],
            evidence: [],
            cells: cells.slots,
          }
        : undefined,
    [cells],
  );
  const paint = { marks: mask.marks, apply: c.paint };
  const disabled = c.busy || c.paused;
  return (
    <>
      <div className="smart-row bench-tools">
        {(Object.keys(actions) as Paint[]).map((k) => (
          <ToolButton
            key={k}
            icon={actions[k][1]}
            label={actions[k][0]}
            active={c.tool === k}
            onClick={() => c.select(k)}
            disabled={disabled}
          />
        ))}
        <ToolButton
          icon={Undo2}
          label="基准撤销"
          compact
          disabled={disabled || !mask.canUndo}
          onClick={() => c.undo(false)}
        />
        <ToolButton
          icon={Redo2}
          label="基准重做"
          compact
          disabled={disabled || !mask.canRedo}
          onClick={() => c.undo(true)}
        />
        <span className="smart-space" />
        <ToolButton
          icon={Box}
          label="基准三维"
          active={c.three}
          onClick={() => c.switchView(!c.three)}
          disabled={disabled}
        />
      </div>
      <div className="smart-row bench-legend">
        <b>目标 {cells.slots.length} 格</b>
        <b>含共墙 {cells.shared.length} 格</b>
        <b>已知非目标 {cells.excluded.length} 格</b>
        <span>未读、空气及受阻格不可标记。「扣除格」可清除标记。</span>
      </div>
      <div className="bench-work" inert={disabled}>
        {c.three ? (
          <SmartGuide
            job={job}
            paint={paint}
            active={active}
            disabled={disabled}
            onCreate={noOp}
            onEdit={noOp}
            onExport={noOp}
          />
        ) : (
          <SmartSurface
            job={job}
            paint={paint}
            candidates={empty}
            selected={points}
            active={active}
            disabled={disabled}
            mark={noOp}
            setPoints={noOp}
            onSelect={noOp}
          />
        )}
      </div>
      {c.paused && <div className="bench-cover">计时已暂停</div>}
    </>
  );
}
function PointHistory({ steps }: { steps: PointStep[] }) {
  return (
    <section className="bench-curve" data-point-curve={steps.length}>
      <h3>引导点复盘 · {steps.length} 轮</h3>
      <p>只列实际引导步骤，按操作顺序对照同一份人工参考。手工补扣会改变最终结果。</p>
      <div className="bench-scroll" role="region" aria-label="各轮引导点与误差" tabIndex={0}>
        <table aria-label="引导点评测曲线">
          <thead>
            <tr>
              <th scope="col">操作</th>
              <th scope="col">总点数</th>
              <th scope="col">正 / 负 / 共享</th>
              <th scope="col">误选</th>
              <th scope="col">漏选</th>
              <th scope="col">交并比</th>
              <th scope="col">变化（百分点）</th>
              <th scope="col">共墙交并比</th>
              <th scope="col">命中排除格</th>
            </tr>
          </thead>
          <tbody>
            {steps.map((row, i) => {
              const {
                step,
                source,
                total,
                positive,
                negative,
                shared,
                geometry,
                sharedScore,
                excludedHits,
              } = row;
              const change = iouChange(steps[i - 1]?.geometry.iou, geometry.iou);
              return (
                <tr
                  key={step}
                  data-step={step}
                  data-source={source}
                  data-total={total}
                  data-positive={positive}
                  data-negative={negative}
                  data-shared={shared}
                  data-fp={geometry.fp}
                  data-fn={geometry.fn}
                  data-iou={geometry.iou}
                  data-excluded-hits={excludedHits}
                  data-shared-iou={sharedScore.iou}
                >
                  <th scope="row">
                    第 {step + 1} 步 · {source === 'automatic' ? '自动' : '手动'}
                  </th>
                  <td>{total}</td>
                  <td>
                    {positive} / {negative} / {shared}
                  </td>
                  <td>{geometry.fp}</td>
                  <td>{geometry.fn}</td>
                  <td>
                    <span className="bench-ratio">
                      {geometry.iou !== null && <i style={{ width: geometry.iou * 100 + '%' }} />}
                      <span>{geometry.iou === null ? '—' : iou(geometry.iou)}</span>
                    </span>
                  </td>
                  <td data-trend={change[0]}>{change}</td>
                  <td title={'共墙误选 ' + sharedScore.fp + ' 格，漏选 ' + sharedScore.fn + ' 格'}>
                    {iou(sharedScore.iou)}
                  </td>
                  <td>{excludedHits}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
function Setup({ control: c }: { control: Controls }) {
  const t = c.trial!,
    file = useRef<HTMLInputElement>(null);
  const { reference, report } = t,
    score = report?.score,
    pins = report?.assisted?.pins;
  return (
    <div className="bench-setup">
      <h2>
        {t.phase === 'skipped'
          ? '已跳过本次'
          : report
            ? '辅助评测已完成'
            : reference
              ? '人工参考已就绪'
              : '比较手工选择与辅助纠错的用时'}
      </h2>
      {t.skipped && (
        <p>
          本次未评分 · <Readout data={t.skipped} />
        </p>
      )}
      {reference && (
        <div className="bench-result" data-reference-exposure={reference.exposure ?? 'unknown'}>
          <strong>
            手工参考 · {exposureLabels[reference.exposure ?? 'unknown']} · {reference.slots.length}{' '}
            格，含共墙 {reference.shared.length} 格，排除 {reference.excluded.length} 格
          </strong>
          <Readout data={reference.timing} />
          {reference.exposure !== 'blind' && (
            <span className="smart-warning">这份参考仅供对照，不能计作独立盲测。</span>
          )}
        </div>
      )}
      {report?.assisted && (
        <div className="bench-result">
          <strong>
            程序辅助 · {report.assisted.slots.length} 格，含共墙 {report.assisted.shared.length} 格
          </strong>
          {pins && (
            <span
              data-benchmark-pins={pins.total}
              data-positive={pins.positive}
              data-negative={pins.negative}
              data-shared={pins.shared}
            >
              保留 {pins.total} 个引导点 · 正点 {pins.positive} · 负点 {pins.negative} · 共享点{' '}
              {pins.shared}
            </span>
          )}
          <Readout data={report.assisted.timing} />
        </div>
      )}
      {score && (
        <div
          className="bench-result"
          data-benchmark-score=""
          data-iou={score.geometry.iou}
          data-fp={score.geometry.fp}
          data-fn={score.geometry.fn}
        >
          <strong>
            交并比 {iou(score.geometry.iou)} · 误选 {score.geometry.fp} 格 · 漏选{' '}
            {score.geometry.fn} 格
          </strong>
          <span>
            共墙交并比 {iou(score.shared.iou)} · 误选中含已标记的非目标 {score.excludedHits} 格
          </span>
          <span>
            {score.savedMs >= 0 ? '节省 ' : '多用 '}
            {seconds(Math.abs(score.savedMs))}（按有效用时比较，请结合误选和漏选复核）
          </span>
        </div>
      )}
      {reference && !!report?.pointCurve?.length && <PointHistory steps={report.pointCurve} />}
      {!report && (
        <>
          {!c.blind && !reference && (
            <p className="smart-warning">
              若已查看自动候选，本次手工记录只适合练习。独立盲测请从提取界面的「盲标参考」开始。
            </p>
          )}
          <p>
            手工计时从空白开始。请完整标出一个目标，共墙也计入目标。「标记排除」用于确定属于邻店等其他对象的方块，误选会单列统计。无法判断时请选择「跳过本次」。
          </p>
          <p>
            辅助计时从当前批次开始，已有的修正会保留。完成时请选中同一目标。没有人工参考时只记录结果和用时。
          </p>
        </>
      )}
      <p>
        {!report && !reference && '只导入你信任且选区相同的手工参考。'}
        仅点击保存才在本机新建基准文件，包含快照摘要、相对格号和用时，不包含原图或文件路径。
      </p>
      <div className="smart-row">
        {report ? (
          <ToolButton label="保存评测结果" icon={Download} onClick={c.save} disabled={c.busy} />
        ) : (
          <>
            {reference ? (
              <ToolButton label="保存人工参考" icon={Download} onClick={c.save} disabled={c.busy} />
            ) : (
              <>
                <ToolButton
                  label="开始手工计时"
                  icon={Hand}
                  onClick={() => c.start(true)}
                  disabled={c.busy}
                />
              </>
            )}
            <ToolButton
              label="开始辅助计时"
              icon={Play}
              onClick={() => c.start(false)}
              disabled={c.busy || c.stopped}
              title={
                c.stopped ? '当前批次已暂停，请退出基准并先继续批次' : '按当前批次的候选开始计时'
              }
            />
          </>
        )}
        <input
          ref={file}
          hidden
          aria-label="导入人工参考"
          type="file"
          accept=".json,application/json"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (f) void c.load(f);
          }}
        />
        <ToolButton
          label="导入人工参考"
          icon={Upload}
          onClick={() => file.current?.click()}
          disabled={c.busy}
        />
      </div>
      {t.note && (
        <p role="status" className="smart-ok" data-basename={t.basename}>
          {t.note} {t.basename}
        </p>
      )}
    </div>
  );
}
export function BenchmarkWorkbench({
  control: c,
  job,
  onClose,
}: {
  control: Controls;
  job: SmartJob;
  onClose: () => void;
}) {
  function shortcut(e: KeyboardEvent) {
    if (
      !c.trial?.mask ||
      e.repeat ||
      e.nativeEvent.isComposing ||
      !(e.ctrlKey || e.metaKey) ||
      !['KeyY', 'KeyZ'].includes(e.code) ||
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLSelectElement
    )
      return;
    e.preventDefault();
    e.stopPropagation();
    c.undo(e.code === 'KeyY' || e.shiftKey);
  }
  return (
    <Dialog title="人工基准" onClose={onClose}>
      <div className="smart-studio bench-shell" onKeyDown={shortcut}>
        <BenchBar control={c} />
        {!job.getSnapshot().revision ? (
          <div className="bench-setup" role="status">
            {job.getSnapshot().notice || '正在准备本地快照…'}
          </div>
        ) : c.trial!.mask ? (
          <ManualView control={c} job={job} />
        ) : (
          <Setup control={c} />
        )}
      </div>
    </Dialog>
  );
}
