import { useState } from 'react';
import { Check, GitBranch, RotateCcw, X, Play, ScanEye, Table2 } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import type { DistrictNodeId, ExecutionMode } from '../../../../packages/client/src/district-graph';
import {
  traceReport,
  type DistrictTraceProps,
  type DistrictRuntimeProps,
  type DistrictSettings,
} from './report';
import { NodeGraph } from './NodeGraph';
import { Detachable } from '../workspace/Detachable';
import { Changes, Conflict, NodeDetails } from './GraphDetails';
import './district-graph.css';

export type DistrictGraphWorkbenchProps = DistrictRuntimeProps | DistrictTraceProps;
const MODE_OPTIONS: Record<ExecutionMode, string> = {
  whole: '整区重算',
  partition_forward: '正序分区',
  partition_shuffled: '乱序分区',
  cleared_cache: '清缓存重跑',
};
function Modes({
  mode,
  onChange,
  disabled,
}: {
  mode: ExecutionMode;
  onChange: (mode: ExecutionMode) => void;
  disabled?: boolean;
}) {
  return (
    <select
      aria-label="执行与对比模式"
      value={mode}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as ExecutionMode)}
    >
      {Object.entries(MODE_OPTIONS).map(([id, label]) => (
        <option key={id} value={id}>
          {label}
        </option>
      ))}
    </select>
  );
}
const flags = [
  ['roadShift', '道路东移 +12'],
  ['ridgeShift', '山脊西移 -32'],
  ['pavingOnly', '仅改铺装配色'],
  ['shortApproach', '缩短引道'],
  ['locked', '锁定首选地块'],
] as const;
function Controls({ settings: s, onChange, busy }: DistrictRuntimeProps) {
  const update = (patch: Partial<DistrictSettings>) => onChange({ ...s, ...patch });
  return (
    <fieldset className="dg-settings" disabled={busy}>
      <div className="dg-row">
        <strong>河湾镇</strong>
        {flags.slice(0, 3).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={s[key]}
            onClick={() => update({ [key]: !s[key] })}
          >
            {label}
          </button>
        ))}
        <Modes mode={s.mode} onChange={(mode) => update({ mode })} />
      </div>
      <div className="dg-row">
        <label>
          道路总宽
          <select
            aria-label="道路总宽"
            value={s.roadWidth}
            onChange={(e) => update({ roadWidth: Number(e.target.value) as 11 | 13 })}
          >
            <option value="13">13 格</option>
            <option value="11">11 格</option>
          </select>
        </label>
        {flags.slice(3).map(([key, label]) => (
          <label key={key}>
            <input
              type="checkbox"
              checked={s[key]}
              onChange={(e) => update({ [key]: e.target.checked })}
            />
            {label}
          </label>
        ))}
        <label>
          立面宽度
          <select
            aria-label="立面宽度"
            value={s.facadeWidth}
            onChange={(e) => update({ facadeWidth: Number(e.target.value) as 29 | 30 })}
          >
            <option value="29">29 格</option>
            <option value="30">30 格</option>
          </select>
        </label>
      </div>
    </fieldset>
  );
}

export function DistrictGraphWorkbench(props: DistrictGraphWorkbenchProps) {
  const runtime = 'settings' in props ? props : null;
  const legacy = 'run' in props ? props : null;
  const report = legacy ? traceReport(legacy) : runtime!.report;
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [showChanges, setShowChanges] = useState(false);
  const selected =
    report?.nodes.find((n) => n.nodeId === (legacy?.selectedNodeId ?? nodeId)) ?? report?.nodes[0];
  const blocked = new Set(report?.conflicts.map((c) => c.nodeId));
  const canPreview =
    !!report?.ok &&
    report.conflicts.length === 0 &&
    !props.staleBanner &&
    !runtime?.busy &&
    !runtime?.running &&
    !runtime?.error &&
    (report.canPreview ?? (runtime?.report?.changed ?? 0) > 0);
  function select(id: string) {
    if (!report?.nodes.some((n) => n.nodeId === id)) return;
    if (legacy) legacy.onSelectNode(id as DistrictNodeId);
    else setNodeId(id);
    setShowChanges(false);
  }
  return (
    <div className="dg-panel" aria-busy={runtime?.busy || runtime?.running}>
      {runtime && <Controls {...runtime} />}
      {legacy && (
        <div className="dg-row dg-options">
          <ToolButton icon={GitBranch} label="道路东移 +12" onClick={legacy.onToggleRoadShift} />
          <ToolButton icon={GitBranch} label="山脊西移 -32" onClick={legacy.onToggleRidgeShift} />
          <ToolButton icon={GitBranch} label="仅改铺装配色" onClick={legacy.onTogglePavingOnly} />
          <Modes mode={legacy.executionMode} onChange={legacy.onChangeMode} />
        </div>
      )}
      {props.staleBanner && (
        <div className="dg-alert dg-banner" role="alert">
          {props.staleBanner}
        </div>
      )}
      {runtime?.error && (
        <div className="dg-alert dg-banner" role="alert">
          {runtime.error}
        </div>
      )}
      {report && !runtime?.busy ? (
        <>
          <div className="dg-row dg-switch">
            <ToolButton
              icon={GitBranch}
              label={'只读节点追溯 (' + report.nodes.length + ')'}
              active={!showChanges}
              onClick={() => setShowChanges(false)}
            />
            <ToolButton
              icon={Table2}
              label="三方差异"
              active={showChanges}
              onClick={() => setShowChanges(true)}
            />
            <span className="dg-muted" title={String(report.generation)}>
              请求 {String(report.generation).slice(-7)}
            </span>
            {runtime?.report && (
              <span>
                变化 {runtime.report.changed} 格 · 恢复旧范围 {runtime.report.restored} 格
              </span>
            )}
            {report.diff && (
              <span className={report.diff.identical ? 'dg-good' : 'dg-bad'}>
                {report.diff.identical ? '完全一致' : '存在差异'}
              </span>
            )}
          </div>
          {showChanges ? (
            <Changes key={report.generation} report={report} />
          ) : (
            <div className="dg-body">
              <div className="dg-left">
                {report.conflicts.map((c, i) => (
                  <Conflict key={i} issue={c} select={select} />
                ))}
                {!!report.nodes.length && (
                  <Detachable id="graph-district" title="街区节点追溯" width={840} height={670}>
                    <section className="district-nodes">
                      <header data-dock-bar>生成步骤</header>
                      <NodeGraph
                        nodes={report.nodes}
                        selected={selected}
                        select={select}
                        blocked={blocked}
                      />
                    </section>
                  </Detachable>
                )}
                <div className="dg-bridge">
                  小桥车行道宽度　
                  {report.bridgeTransitionWidths.length
                    ? '[' + report.bridgeTransitionWidths.join(', ') + ']'
                    : '未返回可用切片'}
                </div>
                {report.backtracks.map((b, i) => (
                  <div className="dg-retry" key={i}>
                    <strong>{b.plotId} · 回退</strong>　{b.rejectedCandidateId} →{' '}
                    {b.fallbackCandidateId}
                    <div>
                      {b.reason === 'blocks_shared_entrance_corridor'
                        ? '首选会阻断共用入口，改用可通行的组合。'
                        : b.reason}
                    </div>
                  </div>
                ))}
              </div>
              {selected && (
                <NodeDetails
                  key={selected.nodeId}
                  node={selected}
                  report={report}
                  select={select}
                />
              )}
            </div>
          )}
        </>
      ) : (
        <div className="dg-empty" role="status">
          <GitBranch aria-hidden="true" />
          {runtime?.busy || runtime?.running
            ? '正在计算街区布局，检查道路、桥梁和地块…'
            : runtime?.error
              ? '未生成街区。请查看上方提示，调整参数或打开河湾街区示例。'
              : '调整上方参数或点击「运行生成图」查看街区布局变化。'}
        </div>
      )}
      <div className="dg-row dg-actions">
        <span className="dg-muted">
          {report && !report.ok
            ? '方案有冲突，场景未改变。'
            : '计算只显示结果。预览并应用后才会修改场景。'}
        </span>
        {runtime && (
          <>
            <ToolButton
              icon={Play}
              label="运行生成图"
              disabled={runtime.busy}
              onClick={() => {
                setShowChanges(false);
                runtime.onRun();
              }}
            />
            <ToolButton
              icon={ScanEye}
              label="预览变化"
              disabled={!canPreview}
              onClick={runtime.onPreview}
            />
          </>
        )}
        {legacy && (
          <>
            <ToolButton
              icon={Check}
              label="提交到会话"
              disabled={!legacy.run.ok || legacy.run.cancelled || !!legacy.staleBanner}
              onClick={legacy.onCommit}
            />
            <ToolButton icon={RotateCcw} label="回退快照" onClick={legacy.onRollback} />
          </>
        )}
        <ToolButton
          icon={X}
          label={runtime ? (runtime.running ? '取消计算' : '清除结果') : '取消预览'}
          disabled={runtime?.busy || (!!runtime && !runtime.running && !report)}
          onClick={props.onCancel}
        />
      </div>
    </div>
  );
}
