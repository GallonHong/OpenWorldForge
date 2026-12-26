import { useId } from 'react';
import { Database, Trees, Route, Building2, Layers, Landmark, Workflow } from 'lucide-react';
import type { DistrictNode } from './report';

const fixed = [
  'terrain_snapshot',
  'road_corridor',
  'bridge_transition',
  'vegetation_scatter',
  'paving_style',
  'plot_siting',
];
const icons = [Database, Route, Landmark, Trees, Layers, Building2];

export function NodeGraph({
  nodes,
  selected,
  select,
  blocked,
}: {
  nodes: readonly DistrictNode[];
  selected?: DistrictNode;
  select: (id: string) => void;
  blocked: ReadonlySet<string>;
}) {
  const arrow = useId();
  const ordered = [...nodes].sort((a, b) => fixed.indexOf(a.nodeId) - fixed.indexOf(b.nodeId));
  const deps = new Set(selected?.dependencies);
  const rows = Math.max(1, Math.ceil(ordered.length / 3));
  return (
    <div className="dg-graph">
      <div
        className="dg-nodes"
        role="group"
        aria-label="生成图节点列表"
        style={{ height: 'calc(var(--dg-step, 116px) * ' + rows + ')' }}
      >
        <svg viewBox={'0 0 600 ' + rows * 116} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            {['#687684', '#efc779'].map((color, i) => (
              <marker
                key={i}
                id={arrow + i}
                orient="auto"
                markerUnits="userSpaceOnUse"
                markerWidth="10"
                markerHeight="8"
                refX="9"
                refY="4"
              >
                <path fill={color} d="M0,0 L10,4 L0,8 Z" />
              </marker>
            ))}
          </defs>
          {ordered.flatMap((n, i) =>
            n.dependencies.map((dep, k) => {
              const j = ordered.findIndex((node) => node.nodeId === dep);
              if (j < 0) return null;
              const x1 = (j % 3) * 200 + 100,
                x2 = (i % 3) * 200 + 100,
                y1 = Math.floor(j / 3) * 116 + 58,
                y2 = Math.floor(i / 3) * 116 + 58;
              const active = n.nodeId === selected?.nodeId;
              const direction = x2 > x1 ? 1 : -1;
              const down = y2 > y1 ? 1 : -1;
              const offset = (k - (n.dependencies.length - 1) / 2) * 20;
              const d =
                y1 === y2
                  ? Math.abs(x2 - x1) === 200
                    ? 'M ' + (x1 + direction * 84) + ' ' + y1 + ' H ' + (x2 - direction * 84)
                    : 'M ' + x1 + ' ' + (y1 + 37) + ' v 13 H ' + (x2 + offset) + ' V ' + (y2 + 37)
                  : 'M ' +
                    x1 +
                    ' ' +
                    (y1 + down * 37) +
                    ' V ' +
                    ((y1 + y2) / 2 + offset / 3) +
                    ' H ' +
                    (x2 + offset) +
                    ' V ' +
                    (y2 - down * 37);
              return (
                <path
                  key={dep + '-' + n.nodeId}
                  d={d}
                  fill="none"
                  stroke={active ? '#efc779' : '#687684'}
                  vectorEffect="non-scaling-stroke"
                  strokeWidth={active ? 2 : 1.4}
                  markerEnd={'url(#' + arrow + (active ? 1 : 0) + ')'}
                />
              );
            }),
          )}
        </svg>
        {ordered.map((trace) => {
          const isDep = deps.has(trace.nodeId),
            isSelected = selected?.nodeId === trace.nodeId;
          const Icon = icons[fixed.indexOf(trace.nodeId)] ?? Workflow;
          const title = trace.label + (isDep ? ' [依赖]' : '');
          return (
            <button
              type="button"
              key={trace.nodeId}
              className={[
                'dg-node',
                isSelected ? 'dg-node--selected' : '',
                isDep ? 'dg-node--dep' : '',
              ].join(' ')}
              data-blocked={blocked.has(trace.nodeId)}
              title={title + ' · ' + trace.nodeId}
              aria-pressed={isSelected}
              onClick={() => select(trace.nodeId)}
            >
              <span className="dg-node-title">
                <Icon aria-hidden="true" />
                <span>{title}</span>
              </span>
              <span>
                {blocked.has(trace.nodeId)
                  ? '冲突'
                  : trace.cacheHit
                    ? '缓存命中'
                    : trace.recomputed
                      ? '已重算'
                      : '未命中缓存'}
              </span>
              <span>
                读 {trace.readCount} · 变 {trace.changeCount}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
