import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import type { DistrictTraceReport, DistrictIssue, DistrictNode } from './report';

function Values({ label, values }: { label: string; values?: readonly string[] }) {
  const [limit, setLimit] = useState(20);
  if (!values?.length) return null;
  return (
    <details>
      <summary>
        {label} · {values.length}
      </summary>
      {values.slice(0, limit).map((value, i) => (
        <div className="dg-value" key={i}>
          {value}
        </div>
      ))}
      {limit < values.length && (
        <button type="button" className="dg-more" onClick={() => setLimit(limit + 20)}>
          再显示 20 项
        </button>
      )}
    </details>
  );
}
export function Conflict({
  issue,
  select,
}: {
  issue: DistrictIssue;
  select: (id: string) => void;
}) {
  return (
    <div className="dg-alert" role="alert">
      <button type="button" onClick={() => select(issue.nodeId)}>
        {issue.code} · {issue.nodeId}
      </button>
      <div>{issue.message}</div>
      {issue.segment && <div>冲突段 {issue.segment}</div>}
      {!!issue.path?.length && <div>路径 {issue.path.join(' → ')}</div>}
      {issue.coords?.length ? (
        <div>
          位置 [{issue.coords[0]!.join(', ')}]{' '}
          {issue.coords.length > 1 ? '等 ' + issue.coords.length + ' 处' : ''}
        </div>
      ) : null}
      {issue.suggestion && <div className="dg-suggestion">{issue.suggestion}</div>}
    </div>
  );
}

export function NodeDetails({
  node,
  report,
  select,
}: {
  node: DistrictNode;
  report: DistrictTraceReport;
  select: (id: string) => void;
}) {
  const names = new Map(report.nodes.map((n) => [n.nodeId, n.label]));
  const bounds = node.bounds;
  return (
    <section className="dg-inspector" aria-label="节点详情">
      <strong>{node.label}</strong>
      <div className="dg-muted">{node.nodeId}</div>
      <div className="dg-counts">
        <span>读取 {node.readCount} 格</span>
        <span>变化 {node.changeCount} 格</span>
      </div>
      <div>
        {node.cacheHit ? '缓存命中' : '缓存未命中'}
        {node.recomputed != null && (node.recomputed ? ' · 已重算' : ' · 未重算')}
      </div>
      {bounds && (
        <div>
          允许写入范围
          <div className="dg-muted">
            [{bounds.min.join(', ')}] 至 [{bounds.max.join(', ')}]
          </div>
        </div>
      )}
      <div>上游依赖</div>
      <div className="dg-upstream">
        {node.dependencies.length ? (
          node.dependencies.map((d) => (
            <button key={d} type="button" disabled={!names.has(d)} onClick={() => select(d)}>
              {names.get(d) ?? d}
            </button>
          ))
        ) : (
          <span className="dg-muted">无</span>
        )}
      </div>
      <Values label="输入" values={node.inputs} />
      <Values label="输出" values={node.outputs} />
      <Values label="候选" values={node.candidates} />
      <Values label="排除" values={node.rejectedCandidates} />
      {report.snapshotDigest && (
        <div className="dg-muted">
          快照标识 <code>{report.snapshotDigest}</code>
        </div>
      )}
    </section>
  );
}

const actions: Record<string, string> = {
  create: '新增',
  update: '更新',
  transfer: '移交',
  restore: '恢复',
  preserve: '保留',
  keep: '保留',
  write: '写入',
  conflict: '冲突',
  replace: '替换',
  remove: '移除',
  add: '新增',
};
const owners: Record<string, string> = { generator: '生成器', manual: '手工', protected: '保护' };
export function Changes({ report }: { report: DistrictTraceReport }) {
  const { changes, diff } = report;
  const [page, setPage] = useState(0);
  const [action, setAction] = useState('');
  const shown = changes?.filter((row) => !action || row.action === action) ?? [];
  const count = Math.max(1, Math.ceil(shown.length / 40));
  const index = Math.min(page, count - 1);
  return (
    <section className="dg-changes" aria-label="三方差异">
      <div className="dg-row dg-options">
        <strong>三方差异 · {changes ? shown.length + ' 条' : '未返回逐格记录'}</strong>
        {changes && (
          <select
            aria-label="按处理方式筛选"
            value={action}
            onChange={(e) => {
              setAction(e.target.value);
              setPage(0);
            }}
          >
            <option value="">全部处理方式</option>
            {Array.from(new Set(changes.map((c) => c.action))).map((key) => (
              <option key={key} value={key}>
                {actions[key] ?? key}
              </option>
            ))}
          </select>
        )}
        <ToolButton
          compact
          label="上一页"
          icon={ChevronLeft}
          disabled={!index}
          onClick={() => setPage(index - 1)}
        />
        <span>
          {index + 1} / {count}
        </span>
        <ToolButton
          compact
          label="下一页"
          icon={ChevronRight}
          disabled={index + 1 >= count}
          onClick={() => setPage(index + 1)}
        />
      </div>
      <div key={index + '-' + action} className="dg-table">
        {shown.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>位置 XYZ</th>
                <th>上次生成</th>
                <th>当前世界</th>
                <th>新候选</th>
                <th>归属</th>
                <th>处理</th>
              </tr>
            </thead>
            <tbody>
              {shown.slice(index * 40, index * 40 + 40).map((row, i) => (
                <tr key={i} data-action={row.action}>
                  <td>{row.at.join(', ')}</td>
                  <td>{row.base}</td>
                  <td>{row.current}</td>
                  <td>{row.next}</td>
                  <td>
                    {owners[row.owner] ?? row.owner}
                    {row.node && <div className="dg-muted">{row.node}</div>}
                  </td>
                  <td>{actions[row.action] ?? row.action}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {diff && (
          <div className="dg-diff">
            <strong>执行对照 · {diff.identical ? '完全一致' : '存在差异'}</strong>
            <div>
              方块 {diff.blockDiffs.length} · 归属 {diff.ownershipDiffs.length} · 实例{' '}
              {diff.instanceDiffs.length} · 冲突 {diff.conflictDiffs.length} · 锚点{' '}
              {diff.anchorDiffs.length}
            </div>
            <Values label="方块" values={diff.blockDiffs} />
            <Values label="归属" values={diff.ownershipDiffs} />
            <Values label="实例" values={diff.instanceDiffs} />
            <Values label="冲突" values={diff.conflictDiffs} />
            <Values label="锚点" values={diff.anchorDiffs} />
          </div>
        )}
      </div>
    </section>
  );
}
