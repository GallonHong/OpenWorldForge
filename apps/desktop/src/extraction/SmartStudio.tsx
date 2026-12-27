import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Box,
  Check,
  ChevronRight,
  CirclePause,
  Clock3,
  Combine,
  FolderPlus,
  Download,
  History,
  Layers,
  ListChecks,
  Minus,
  Play,
  Plus,
  Plug,
  Redo2,
  RefreshCcw,
  RotateCcw,
  ScanSearch,
  Scissors,
  Share2,
  Undo2,
  Unplug,
  X,
} from 'lucide-react';
import { Dialog, Separator, ToolButton } from '@owf/ui';
import type { AssetLibraryStore } from '@owf/client';
import type { Snapshot } from '../../../../packages/client/src/extraction';
import { SmartJob, explain, type SmartAction, type SmartCandidate } from './SmartJob';
import { SmartSurface, chip } from './SmartSurface';
import { SmartGuide } from './SmartGuide';
import { ArtworkPacks } from '../BlockArtwork';
import { GrantPanel } from '../mcp/McpControls';
import { PinBudget } from './PinBudget';
import {
  entityReport,
  trainingWarning,
} from '../../../../packages/client/src/extraction/entity-policy';
import { EntityDetails, legacyCopyHint, modeHint } from './EntityReport';
import { BenchmarkWorkbench, BenchBar, useBenchmark } from './Benchmark';
import './smart-studio.css';

const kinds = { building: '建筑', unit: '店铺', space: '共用空间', object: '内饰', set: '组合' };
type Props = {
  src: Snapshot;
  library: AssetLibraryStore;
  onClose: () => void;
  blind?: boolean;
  startMcp?: boolean;
};

export function SmartStudio({ src, library, onClose, blind, startMcp }: Props) {
  const job = useMemo(() => new SmartJob(src, library), [src, library]);
  const state = useSyncExternalStore(job.subscribe, job.getSnapshot);
  const { candidates, busy, revision, connection, stopped, undone, saved } = state;
  const bench = useBenchmark(job, !!blind, onClose);
  const [choice, choose] = useState<string>();
  const [guide, setGuide] = useState(false);
  const [creating, setCreating] = useState(false);
  const [checked, check] = useState<string[]>([]);
  const [points, setPoints] = useState<number[]>([]);
  const [hover, mark] = useState<string>();
  const [highlight, setHighlight] = useState<string>();
  const [filter, setFilter] = useState(false);
  const [logs, showLogs] = useState(false);
  const [ask, setAsk] = useState<'undo' | 'new'>();
  const [granting, grant] = useState(false);
  const [mcpError, setMcpError] = useState('');
  const [feedback, say] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const studio = useRef<HTMLDivElement>(null);
  function focusCanvas() {
    studio.current?.querySelector('canvas')?.focus({ preventScroll: true });
  }
  const remembered = useRef(new Map<string, string>());
  const training = src.mode === 'training';
  const legacyHint = legacyCopyHint(src);
  const packs = useContext(ArtworkPacks);
  const latestPacks = useRef(packs);
  latestPacks.current = packs;
  const grantText =
    (training
      ? '授权整个提取窗口，可调整候选和撤回本批，禁止入库。关闭工作台或停用 MCP 即撤权。'
      : '授权整个提取窗口，可自动入库和撤回本批。关闭工作台或停用 MCP 即撤权。') +
    '图像按授权时的材质在本机合成，缺图用示意色。仅提供合成图，不提供资源包路径、文件或原始贴图。';
  const reports = useMemo(
    () => new Map(candidates.map((c) => [c.id, entityReport(src, c.cells)])),
    [src, candidates],
  );
  const needsReview = (item: SmartCandidate) =>
    item.incomplete || item.reasons.length > 0 || !!reports.get(item.id)?.restricted.length;
  const pending = candidates.filter(needsReview);
  const visible = filter ? pending : candidates;
  const picked = visible.find((item) => item.id === choice);
  const active = guide ? (creating ? undefined : picked) : (picked ?? visible[0]);
  const selected = checked.filter((id) => candidates.some((c) => c.id === id));
  const report = active ? reports.get(active.id) : undefined;
  const blocked = !!report?.restricted.length;
  const parent = candidates.find((c) => c.id === active?.parent);
  const children = active ? candidates.filter((c) => c.parent === active.id) : [];
  const point = points.at(-1);
  const child =
    children.find((c) => point !== undefined && c.cells.includes(point)) ??
    children.find((c) => c.id === remembered.current.get(active?.id ?? '')) ??
    children[0];
  const locked =
    !revision || busy || stopped || undone || granting || bench.paused || !!bench.trial?.busy;
  const current = active ? [active.id] : [];
  const lineage: SmartCandidate[] = [];
  for (let item = active; item; item = candidates.find((c) => c.id === item?.parent))
    lineage.unshift(item);
  useEffect(() => {
    let live = true;
    if (startMcp) grant(true);
    void job
      .open()
      .then(async () => {
        if (!live || !startMcp) return;
        const ready = job.getSnapshot();
        if (!ready.revision || ready.stopped || ready.undone || blind) {
          setMcpError(
            ready.stopped
              ? '提取已暂停。请点「继续」再启用 MCP。'
              : '提取 MCP 未启动。' + (ready.notice || '请先完成识别。'),
          );
          return;
        }
        await job.enableMcp(latestPacks.current);
      })
      .catch((e) => {
        if (!live) return;
        if (startMcp) setMcpError('提取 MCP 启用失败。' + explain(e));
        else say(explain(e));
      })
      .finally(() => {
        if (live) grant(false);
      });
    return () => {
      live = false;
      job.close();
    };
  }, [job]);
  useEffect(() => say(''), [state.notice]);
  useEffect(() => {
    check((ids) => ids.filter((id) => candidates.some((c) => c.id === id)));
    setHighlight(undefined);
  }, [candidates]);
  useLayoutEffect(() => {
    const pane = list.current;
    const row = pane?.querySelector<HTMLElement>('[data-active="true"]');
    if (!pane || !row) return;
    const y = row.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    if (y < 0) pane.scrollTop += y;
    else if (y + row.offsetHeight > pane.clientHeight)
      pane.scrollTop += y + row.offsetHeight - pane.clientHeight;
  }, [active?.id, filter]);
  async function run(fn: () => Promise<unknown>) {
    say('');
    try {
      await fn();
    } catch (e) {
      say(explain(e));
    }
  }
  function select(id: string) {
    const item = candidates.find((c) => c.id === id);
    if (item?.parent) remembered.current.set(item.parent, id);
    if (!item) return;
    if (!visible.includes(item)) setFilter(false);
    setCreating(false);
    choose(id);
  }
  function edit(action: SmartAction) {
    if (locked) return;
    focusCanvas();
    void run(async () => {
      const next = await job.edit(action);
      bench.record(action.op, candidates, next.candidates);
      const added = next.candidates.find((n) => !candidates.some((c) => c.id === n.id));
      if (
        action.op === 'suggest' ||
        action.op === 'guide' ||
        (guide && (action.op === 'undo' || action.op === 'redo'))
      ) {
        const applied = action.op === 'undo' ? state.history.at(-1) : next.history.at(-1);
        if (applied?.op === 'suggest') {
          setGuide(true);
          setFilter(false);
          setCreating(false);
          choose(action.op === 'undo' ? applied.ids?.[0] : (added?.id ?? applied.ids?.[0]));
          setPoints([]);
          return;
        }
        const id = applied?.ids?.[0] ?? added?.id ?? active?.id;
        const target = next.candidates.find((c) => c.id === id && c.guidance);
        if (target || applied?.op === 'guide') {
          setFilter(false);
          setCreating(!target);
          choose(target?.id);
        }
      } else if (action.op === 'confirm' && active?.guidance) {
        setFilter(false);
        choose(active.id);
      } else if (action.op === 'focus' || action.op === 'split' || action.op === 'scan') {
        setFilter(false);
        choose(added?.id);
      } else if (action.op === 'merge') {
        choose(action.ids?.[0]);
        check([]);
      }
      setPoints([]);
    });
  }
  function level(id?: string) {
    if (!id) return;
    focusCanvas();
    select(id);
  }
  function shortcut(e: KeyboardEvent) {
    if (
      e.nativeEvent.isComposing ||
      e.defaultPrevented ||
      e.repeat ||
      e.altKey ||
      (e.target as Element).closest?.('input,textarea,select,[contenteditable=true]')
    )
      return;
    if (e.ctrlKey || e.metaKey) {
      if (e.code !== 'KeyZ' && e.code !== 'KeyY') return;
      const redo = e.code === 'KeyY' || e.shiftKey;
      if (redo ? state.canRedo : state.history.length > 1) edit({ op: redo ? 'redo' : 'undo' });
    } else if (guide) return;
    else if (e.key === 'Escape' && points.length) setPoints([]);
    else if (e.code === 'BracketLeft') level(child?.id);
    else if (e.code === 'BracketRight') level(parent?.id);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  function confirm() {
    setAsk(undefined);
    job.disableMcp();
    if (ask === 'undo') void run(() => job.undoBatch());
    else {
      choose(undefined);
      check([]);
      setPoints([]);
      remembered.current.clear();
      setCreating(true);
      setFilter(false);
      void run(() => job.open(undefined, true));
    }
  }
  function toggleMcp() {
    setMcpError('');
    if (connection) {
      job.disableMcp();
      say('MCP 已停用');
      return;
    }
    grant(true);
    void job
      .enableMcp(packs)
      .catch((e) => setMcpError('提取 MCP 启用失败。' + explain(e)))
      .finally(() => grant(false));
  }
  const all = visible.length > 0 && visible.every((c) => selected.includes(c.id));
  const checkedPending = pending.filter((c) => selected.includes(c.id)).length;
  const sameParent = selected.every(
    (id) =>
      candidates.find((c) => c.id === id)?.parent ===
      candidates.find((c) => c.id === selected[0])?.parent,
  );
  if (bench.trial && !bench.assisted)
    return <BenchmarkWorkbench job={job} control={bench} onClose={bench.close} />;
  return (
    <>
      <Dialog title="智能识别工作台" onClose={bench.assisted ? bench.close : onClose}>
        <div
          ref={studio}
          className="smart-studio"
          data-revision={revision}
          data-extraction-mode={src.mode}
          data-restricted-count={src.restricted?.length ?? 0}
          data-stripped-count={src.stripped?.length ?? 0}
          data-batch={state.batchId}
          data-busy={busy}
          data-stopped={stopped}
          data-undone={undone}
          onKeyDown={shortcut}
        >
          {bench.assisted && <BenchBar control={bench} active={active} blocked={blocked} />}
          <div className="smart-row smart-head" inert={bench.paused || !!bench.trial?.busy}>
            <strong title={src.source.displayName}>{src.source.displayName}</strong>
            <span>
              {src.size.join(' × ')} · {job.blocks.length.toLocaleString()} 格
            </span>
            <span className="smart-space" />
            <ToolButton
              icon={Clock3}
              label="人工基准"
              compact={false}
              disabled={locked || !!connection || bench.assisted}
              title={connection ? '请先停用 MCP 再开始人工基准' : '手工盲标或辅助计时，不自动保存'}
              onClick={bench.open}
            />
            <ToolButton
              label="三维蒙版"
              icon={Box}
              active={guide}
              title={guide ? '返回正交视图' : '旋转查看实心格，使用正点、负点和共享点分割'}
              disabled={busy}
              onClick={() => {
                if (!guide) {
                  const target = active?.guidance ? active : candidates.find((c) => c.guidance);
                  setCreating(!target);
                  if (target) choose(target.id);
                  setFilter(false);
                }
                setGuide(!guide);
              }}
            />
            <ToolButton
              icon={RefreshCcw}
              label="重新识别"
              disabled={locked || candidates.some((c) => c.manual || c.guidance)}
              onClick={() => edit({ op: 'scan' })}
            />
            <ToolButton
              icon={Undo2}
              compact
              label="撤销"
              shortcut="Ctrl+Z"
              disabled={locked || state.history.length <= 1}
              onClick={() => edit({ op: 'undo' })}
            />
            <ToolButton
              icon={Redo2}
              compact
              label="重做"
              shortcut="Ctrl+Y"
              disabled={locked || !state.canRedo}
              onClick={() => edit({ op: 'redo' })}
            />
            <Separator />
            <ToolButton
              icon={History}
              label="操作记录"
              active={logs}
              onClick={() => showLogs(!logs)}
            />
            <ToolButton
              icon={connection ? Unplug : Plug}
              label={connection ? '停用 MCP' : '启用 MCP'}
              title={connection ? '停用 MCP 并撤销整个提取窗口的访问授权' : grantText}
              active={!!connection}
              disabled={bench.assisted || (!connection && locked)}
              onClick={toggleMcp}
            />
          </div>
          {(src.mode || legacyHint) && (
            <div className="smart-row smart-policy">
              {src.mode && <EntityDetails src={src} report={entityReport(src)} />}
              <span>
                {legacyHint ?? (src.mode && modeHint[src.mode])}{' '}
                {!!src.restricted?.length && '红色方块受阻，仅可识别。'}
              </span>
            </div>
          )}
          {mcpError && !connection && (
            <div role="alert" className="smart-row smart-grant">
              {mcpError}
            </div>
          )}
          {granting && !connection && (
            <div role="status" className="smart-row smart-grant">
              正在完成识别并启用提取 MCP…
            </div>
          )}
          {connection && (
            <div className="smart-row smart-grant">
              <GrantPanel port={connection.port} compact />
              <span>{grantText}</span>
            </div>
          )}
          <div className="smart-body" inert={bench.paused || !!bench.trial?.busy}>
            <div className="smart-left">
              {guide && (
                <SmartGuide
                  job={job}
                  active={active}
                  onCreate={() => {
                    setCreating(true);
                    setFilter(false);
                  }}
                  disabled={locked}
                  onEdit={edit}
                  exportBlocked={blocked}
                  onExport={() => active && void run(() => job.exportGuidance(active.id))}
                />
              )}
              <div className="smart-ortho" hidden={guide}>
                <SmartSurface
                  job={job}
                  candidates={candidates}
                  active={active}
                  selected={points}
                  setPoints={setPoints}
                  mark={mark}
                  highlighted={highlight}
                  onSelect={select}
                  disabled={locked}
                />
                <div className="smart-row smart-points">
                  <span className="smart-count">选点 {points.length}</span>
                  <ToolButton
                    label="清空点位"
                    compact
                    icon={X}
                    shortcut="Esc"
                    disabled={!points.length}
                    onClick={() => setPoints([])}
                  />
                  <Separator />
                  <ToolButton
                    label="识别单件"
                    icon={ScanSearch}
                    title="点选一个实心格，识别内饰与组合"
                    disabled={locked || points.length !== 1}
                    onClick={() => edit({ op: 'focus', slots: points })}
                  />
                  <ToolButton
                    label="拆分"
                    icon={Scissors}
                    title="选中末级对象，再点 2 至 32 个主体点"
                    disabled={
                      locked ||
                      !active ||
                      children.length > 0 ||
                      points.length < 2 ||
                      points.length > 32
                    }
                    onClick={() => edit({ op: 'split', ids: current, slots: points })}
                  />
                  <ToolButton
                    label="补选"
                    icon={Plus}
                    title="将点位加入当前对象"
                    disabled={locked || !active || !points.length}
                    onClick={() => edit({ op: 'add', ids: current, slots: points })}
                  />
                  <ToolButton
                    label="扣除"
                    icon={Minus}
                    title="从当前对象扣除点位"
                    disabled={locked || !active || !points.length}
                    onClick={() => edit({ op: 'subtract', ids: current, slots: points })}
                  />
                  <ToolButton
                    label="共享"
                    icon={Share2}
                    title="勾选至少两个同级对象，共享所选点位"
                    disabled={locked || selected.length < 2 || !points.length || !sameParent}
                    onClick={() => edit({ op: 'share', ids: selected, slots: points })}
                  />
                </div>
                <div className="smart-row smart-path">
                  <ToolButton
                    label="缩小一级"
                    icon={ArrowDownLeft}
                    shortcut="["
                    disabled={!child}
                    onClick={() => level(child?.id)}
                  />
                  <ToolButton
                    label="扩大一级"
                    icon={ArrowUpRight}
                    shortcut="]"
                    disabled={!parent}
                    onClick={() => level(parent?.id)}
                  />
                  <Separator />
                  <div>
                    {lineage.map((item, i) => (
                      <span key={item.id}>
                        {i > 0 && <ChevronRight />}
                        <button onClick={() => select(item.id)}>{item.name}</button>
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>
            <div className="smart-side">
              <div className="smart-row smart-listbar">
                <Layers />
                <strong>候选 {candidates.length}</strong>
                <span className="smart-space" />
                <ToolButton
                  label="只看待核"
                  icon={ListChecks}
                  active={filter}
                  onClick={() => setFilter(!filter)}
                />
                <span className="smart-warning">{pending.length}</span>
              </div>
              <div className="smart-row smart-checkbar">
                <label>
                  <input
                    type="checkbox"
                    aria-label="全选当前列表"
                    checked={all}
                    disabled={!visible.length || busy}
                    onChange={() =>
                      check(
                        all
                          ? selected.filter((id) => !visible.some((c) => c.id === id))
                          : [...new Set([...selected, ...visible.map((c) => c.id)])],
                      )
                    }
                  />
                  已勾选 {selected.length}
                </label>
                <span className="smart-space" />
                <ToolButton
                  label="清空勾选"
                  compact
                  icon={X}
                  disabled={!selected.length}
                  onClick={() => check([])}
                />
                <ToolButton
                  label="合并"
                  icon={Combine}
                  title="勾选两个或更多同级同类末级对象"
                  disabled={locked || selected.length < 2 || !sameParent}
                  onClick={() => edit({ op: 'merge', ids: selected })}
                />
              </div>
              <div className="smart-list" ref={list} role="group" aria-label="识别候选">
                {visible.map((item) => {
                  const stored = saved.includes(item.id);
                  const metadata = reports.get(item.id)!;
                  return (
                    <div
                      className="smart-item"
                      key={item.id}
                      data-id={item.id}
                      data-kind={item.kind}
                      data-active={item === active}
                      data-pending={needsReview(item)}
                      data-blocked={metadata.restricted.length}
                      data-stripped={metadata.stripped.length}
                      data-incomplete={!!item.incomplete}
                      data-guided={!!item.guidance}
                      data-saved={stored}
                      data-hover={item.id === hover}
                      onMouseEnter={() => setHighlight(item.id)}
                      onMouseLeave={() => setHighlight(undefined)}
                    >
                      <input
                        type="checkbox"
                        aria-label={'勾选 ' + item.name}
                        checked={selected.includes(item.id)}
                        disabled={busy}
                        onChange={(e) =>
                          check(
                            e.target.checked
                              ? [...selected, item.id]
                              : selected.filter((id) => id !== item.id),
                          )
                        }
                      />
                      <button
                        type="button"
                        aria-label={item.name}
                        title={
                          item.name + ' · ' + kinds[item.kind] + ' · ' + item.cells.length + ' 格'
                        }
                        aria-pressed={active === item}
                        onClick={() => select(item.id)}
                      >
                        {item.parent && <span className="smart-child">└</span>}
                        <i style={{ background: chip(candidates.indexOf(item)) }} />
                        <span>
                          {item.guidance && '蒙版 · '}
                          {item.name}
                        </span>
                        <small>{item.cells.length} 格</small>
                        {stored ? (
                          <small className="smart-ok">已入库</small>
                        ) : metadata.restricted.length ? (
                          <small className="smart-warning">受阻 {metadata.restricted.length}</small>
                        ) : needsReview(item) ? (
                          <small className="smart-warning">待核</small>
                        ) : (
                          <small>
                            {training
                              ? '仅几何'
                              : metadata.stripped.length
                                ? '已简化'
                                : item.manual
                                  ? '人工'
                                  : '可入库'}
                          </small>
                        )}
                      </button>
                    </div>
                  );
                })}
                {!visible.length && (
                  <p>
                    {!revision
                      ? '等待识别结果'
                      : filter
                        ? '没有待核项'
                        : '未发现建筑，可点选实心格识别单件。'}
                  </p>
                )}
              </div>
              {active && (
                <div className="smart-info">
                  <div className="smart-row">
                    <strong>
                      {kinds[active.kind]} · {active.name}
                    </strong>
                    <span className="smart-space" />
                    <ToolButton
                      label="确认当前"
                      icon={Check}
                      disabled={
                        locked ||
                        blocked ||
                        active.incomplete ||
                        (!active.reasons.length && active.manual)
                      }
                      title={
                        blocked
                          ? '仍含受阻方块，不能通过确认跳过限制'
                          : active.incomplete
                            ? '范围未知，请扩大范围后重新框选'
                            : '已核对范围及依附关系，确认当前候选'
                      }
                      onClick={() => edit({ op: 'confirm', ids: current })}
                    />
                  </div>
                  <PinBudget
                    key={active.id + '-' + revision}
                    item={active}
                    disabled={locked}
                    onEdit={edit}
                  />
                  {src.mode && report && (
                    <div className="smart-entity">
                      <EntityDetails src={src} report={report} />
                      {blocked && (
                        <p className="smart-warning">
                          含受阻方块，仅可识别。请核对坐标，修正归属或重新框选。
                        </p>
                      )}
                    </div>
                  )}
                  {active.incomplete && (
                    <p className="smart-warning">
                      范围未知，请扩大范围后重新框选，补齐来源再复核。
                    </p>
                  )}
                  {active.reasons.map((reason, i) => (
                    <p key={i} className="smart-warning">
                      {reason}
                    </p>
                  ))}
                  {active.evidence.map((text, i) => (
                    <p key={i}>{text}</p>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="smart-row smart-report">
            <output className="smart-status" title={feedback || state.notice}>
              {feedback || state.notice}
            </output>
            <span>
              {undone ? '已撤回' : stopped ? '已暂停' : busy ? '处理中' : 'r' + revision} · 已入库{' '}
              {saved.length}
            </span>
          </div>
          <div className="smart-row smart-actions">
            <ToolButton
              label="新建批次"
              icon={Plus}
              disabled={bench.assisted || busy || granting}
              onClick={() => setAsk('new')}
            />
            <ToolButton
              label="撤回本批"
              icon={RotateCcw}
              disabled={bench.assisted || busy || !revision || undone}
              onClick={() => setAsk('undo')}
            />
            <ToolButton
              label="停止"
              icon={CirclePause}
              disabled={bench.assisted || !revision || stopped || undone}
              onClick={() => void run(() => job.stop())}
            />
            <ToolButton
              label="继续"
              icon={Play}
              disabled={bench.assisted || !revision || busy || undone}
              onClick={() => void run(() => job.resume())}
            />
            <span className="smart-space" />
            {!training && checkedPending > 0 && (
              <span className="smart-warning">跳过 {checkedPending} 件待核或受阻对象</span>
            )}
            <ToolButton
              label="导出当前"
              icon={Download}
              disabled={locked || !active || needsReview(active)}
              title={
                blocked
                  ? '含受阻方块，不能导出'
                  : training
                    ? '仅导出几何结构，实体内容已去除'
                    : (legacyHint ?? '保存独立结构副本，不覆盖原地图')
              }
              onClick={() =>
                active &&
                void run(async () => {
                  const path = await job.saveCopy(active.id);
                  say('已保存 ' + path);
                })
              }
            />
            <ToolButton
              label="当前入库"
              icon={FolderPlus}
              title={
                training
                  ? trainingWarning
                  : blocked
                    ? '含受阻方块，不能入库'
                    : active?.reasons.length
                      ? '请先解决当前待核项'
                      : '只保存实心格，空隙不覆盖目标'
              }
              disabled={
                training || locked || !active || needsReview(active) || saved.includes(active.id)
              }
              onClick={() => void run(() => job.store(current))}
            />
            <ToolButton
              label="勾选入库"
              icon={ListChecks}
              title={training ? trainingWarning : '分别保存勾选的对象，跳过受阻和待核项'}
              disabled={
                training || locked || !selected.length || selected.length === checkedPending
              }
              onClick={() => void run(() => job.store(selected))}
            />
          </div>
          {bench.paused && <div className="bench-cover">计时已暂停</div>}
        </div>
      </Dialog>
      {logs && (
        <Dialog title="操作记录" onClose={() => showLogs(false)}>
          <div className="smart-history">
            <p>本批次 · {state.batchId}</p>
            <ol>
              {state.logs
                .slice()
                .reverse()
                .map((text, i) => (
                  <li key={i}>{text}</li>
                ))}
            </ol>
          </div>
        </Dialog>
      )}
      {ask && (
        <Dialog
          title={ask === 'undo' ? '撤回本批素材' : '新建识别批次'}
          onClose={() => setAsk(undefined)}
        >
          <p>
            {ask === 'undo'
              ? '撤回本批新入库且未使用、未修改的素材，保留已使用或有变更的素材。'
              : '重新识别并替换本次复核断点。已入库的素材保留。'}
          </p>
          <div className="smart-row">
            <ToolButton label="取消" icon={X} onClick={() => setAsk(undefined)} />
            <ToolButton
              label={ask === 'undo' ? '确认撤回' : '确认新建'}
              icon={Check}
              onClick={confirm}
            />
          </div>
        </Dialog>
      )}
    </>
  );
}
