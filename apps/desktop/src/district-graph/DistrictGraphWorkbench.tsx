import { Check, GitBranch, RotateCcw, X } from 'lucide-react';
import { Foldout, Panel, Property, Select, ToolButton } from '@owf/ui';
import type {
  DistrictDiffResult,
  DistrictNodeId,
  DistrictRunResult,
  ExecutionMode,
  NodeTrace,
} from '../../../../packages/client/src/district-graph';
import './district-graph.css';

export interface DistrictGraphWorkbenchProps {
  run: DistrictRunResult;
  diff?: DistrictDiffResult;
  selectedNodeId: DistrictNodeId | null;
  executionMode: ExecutionMode;
  staleBanner?: string | null;
  onSelectNode: (nodeId: DistrictNodeId) => void;
  onChangeMode: (mode: ExecutionMode) => void;
  onToggleRoadShift: () => void;
  onToggleRidgeShift: () => void;
  onTogglePavingOnly: () => void;
  onCommit: () => void;
  onRollback: () => void;
  onCancel: () => void;
}

const MODE_OPTIONS: Record<ExecutionMode, string> = {
  whole: '整区重算',
  partition_forward: '正序分区',
  partition_shuffled: '乱序/逆序分区',
  cleared_cache: '清缓存重跑',
};

function traceStatus(trace: NodeTrace): string {
  if (trace.conflicts.length > 0) return `冲突(${trace.conflicts.length})`;
  if (trace.cacheHit && !trace.recomputed) return '缓存命中';
  return `变更 ${trace.changedCells.length} 格`;
}

export function DistrictGraphWorkbench({
  run,
  diff,
  selectedNodeId,
  executionMode,
  staleBanner,
  onSelectNode,
  onChangeMode,
  onToggleRoadShift,
  onToggleRidgeShift,
  onTogglePavingOnly,
  onCommit,
  onRollback,
  onCancel,
}: DistrictGraphWorkbenchProps) {
  const selected = run.nodeTraces.find((n) => n.nodeId === selectedNodeId) ?? run.nodeTraces[0];
  const deps = new Set<DistrictNodeId>(selected?.dependencies ?? []);

  return (
    <Panel icon={GitBranch} label="河湾镇街区生成图与局部重算">
      <div className="dg-panel">
        <Property label="运行状态">
          {run.cancelled
            ? '已取消（不追加历史）'
            : run.ok
              ? `可执行 · generation ${run.generation}`
              : `已阻断/回退 · 冲突 ${run.conflicts.length}`}
        </Property>
        <Property label="小桥过渡宽度">
          {run.bridgeTransitionWidths.length > 0
            ? `[${run.bridgeTransitionWidths.join(', ')}]`
            : '无可行解'}
        </Property>
        <Select
          icon={GitBranch}
          label="执行与对比模式"
          options={MODE_OPTIONS}
          value={executionMode}
          onChange={onChangeMode}
        />

        {staleBanner && (
          <div className="dg-alert" role="alert">
            {staleBanner}
          </div>
        )}
        {run.conflicts.map((c, idx) => (
          <div key={`${c.code}-${idx}`} className="dg-alert" role="alert">
            {`${c.code}（${c.nodeId}）：${c.message}`}
          </div>
        ))}

        <Foldout label={`只读节点追溯 (${run.nodeTraces.length})`}>
          <div className="dg-nodes" role="group" aria-label="生成图节点列表">
            {run.nodeTraces.map((trace) => {
              const isSelected = selected?.nodeId === trace.nodeId;
              const isDep = deps.has(trace.nodeId);
              const className = [
                'dg-node',
                isSelected ? 'dg-node--selected' : '',
                isDep ? 'dg-node--dep' : '',
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <button
                  key={trace.nodeId}
                  type="button"
                  className={className}
                  aria-pressed={isSelected}
                  onClick={() => onSelectNode(trace.nodeId)}
                >
                  <span>{`${trace.label}${isDep ? ' [依赖]' : ''}`}</span>
                  <span>{traceStatus(trace)}</span>
                </button>
              );
            })}
          </div>
        </Foldout>

        {selected && (
          <Foldout label={`节点详情：${selected.label}`}>
            <Property label="采样范围 (readSet)">{`${selected.readSet.length} 格`}</Property>
            <Property label="实际变化 (changed)">{`${selected.changedCells.length} 格`}</Property>
            <Property label="上游依赖">
              {selected.dependencies.length > 0 ? selected.dependencies.join(', ') : '无'}
            </Property>
            <Property label="允许写入范围">
              {`[${selected.allowedWriteBounds.min.join(',')}] .. [${selected.allowedWriteBounds.max.join(',')}]`}
            </Property>
            <Property label="候选 / 淘汰">
              {`${selected.candidates.length} / ${selected.rejectedCandidates.length}`}
            </Property>
          </Foldout>
        )}

        {diff && (
          <Foldout label="差异查看器">
            <div className="dg-diff">
              <Property label="一致性">{diff.identical ? '完全一致' : '存在差异'}</Property>
              <Property label="方块差异">{`${diff.blockDiffs.length} 格`}</Property>
              <Property label="归属差异">{`${diff.ownershipDiffs.length} 格`}</Property>
              <Property label="实例/冲突差异">
                {`${diff.instanceDiffs.length} / ${diff.conflictDiffs.length}`}
              </Property>
            </div>
          </Foldout>
        )}

        <div className="dg-actions">
          <ToolButton icon={GitBranch} label="道路东移 +12" onClick={onToggleRoadShift} />
          <ToolButton icon={GitBranch} label="山脊西移 -32" onClick={onToggleRidgeShift} />
          <ToolButton icon={GitBranch} label="仅改铺装配色" onClick={onTogglePavingOnly} />
          <ToolButton icon={Check} label="提交到会话" disabled={!run.ok} onClick={onCommit} />
          <ToolButton icon={RotateCcw} label="回退快照" onClick={onRollback} />
          <ToolButton icon={X} label="取消预览" onClick={onCancel} />
        </div>
      </div>
    </Panel>
  );
}
