import { useMemo, useState } from 'react';
import { Blend, Brush, Link2, Plus, Power, RotateCcw, Trash2 } from 'lucide-react';
import { Foldout, Property, ToolButton } from '@owf/ui';
import {
  slopePreset,
  surfaceNodes,
  type MaterialGraph,
  type PlanRegion,
  type PlanPreview,
  type SurfaceNode,
  type MaterialPool,
  type MaterialNode,
  type FixedMaterialGraph,
  editableGraph,
} from '@owf/client';
import { Integer } from '../world-planning/region-controls';
import { MAX_SEED } from '../world-planning/plan-edit';
import { GraphCanvas } from './GraphCanvas';
import {
  brushKey,
  graphIssue,
  graphMessage,
  presets,
  readBrushes,
  type Brush as BrushPreset,
} from './graph-model';
import { operations, removeNode } from './editable';
import { EditableInspector, NodeHelp } from './EditableInspector';
import { PoolEditor } from './PoolEditor';
import './graph-canvas.css';

function loadBrushes() {
  try {
    return { items: readBrushes(localStorage.getItem(brushKey)) };
  } catch {
    return { items: [], error: '本机笔刷不可读，保留原记录' };
  }
}
function BrushLibrary({
  graph,
  change,
}: {
  graph: MaterialGraph;
  change: (g: MaterialGraph) => void;
}) {
  const [library, setLibrary] = useState(loadBrushes);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [choice, setChoice] = useState('');
  function apply(key: string) {
    const brush = key.startsWith('p')
      ? presets[Number(key.slice(1))]
      : library.items[Number(key.slice(1))];
    if (!brush) return;
    change(structuredClone({ ...brush.graph, enabled: true }));
    setMessage('已套用 · ' + brush.name);
    setChoice(key);
  }
  const used = library.items.some((item) => item.name === name.trim());
  function store(items: BrushPreset[], note: string) {
    try {
      localStorage.setItem(brushKey, JSON.stringify(items));
      setLibrary({ items });
      setMessage(note);
      setChoice('');
    } catch {
      setMessage('无法保存笔刷，请检查本机存储');
    }
  }
  return (
    <Foldout label="预设与笔刷">
      <Property label="套用">
        <select aria-label="选择材质预设" value={choice} onChange={(e) => apply(e.target.value)}>
          <option value="" disabled>
            选择预设或本机笔刷
          </option>
          <optgroup label="内置预设">
            {presets.map((b, i) => (
              <option key={i} value={'p' + i}>
                {b.name}
              </option>
            ))}
          </optgroup>
          {library.items.length > 0 && (
            <optgroup label="本机笔刷">
              {library.items.map((b, i) => (
                <option key={i} value={'b' + i}>
                  {b.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        {choice && (
          <ToolButton compact icon={RotateCcw} label="重新套用" onClick={() => apply(choice)} />
        )}
        {choice.startsWith('b') && (
          <ToolButton
            icon={Trash2}
            compact
            label="删除所选笔刷"
            onClick={() =>
              store(
                library.items.filter((_, i) => choice !== 'b' + i),
                '已删除本机笔刷',
              )
            }
          />
        )}
      </Property>
      <Property label="笔刷名称">
        <input
          aria-label="笔刷名称"
          maxLength={48}
          value={name}
          placeholder="输入新名称"
          onChange={(e) => {
            setName(e.target.value);
            setMessage('');
          }}
        />
      </Property>
      <div className="mg-row mg-buttons">
        <ToolButton
          icon={Brush}
          label="保存为笔刷"
          disabled={
            !name.trim() ||
            used ||
            !!library.error ||
            library.items.length >= 32 ||
            !!graphIssue(graph)
          }
          onClick={() => {
            store(
              [
                ...library.items,
                { name: name.trim(), graph: structuredClone({ ...graph, enabled: true }) },
              ],
              '已保存，可在其他区域套用',
            );
            setName('');
          }}
        />
      </div>
      <p role="status">
        {library.error ||
          message ||
          (used
            ? '笔刷名称已存在，请换名。'
            : library.items.length >= 32
              ? '最多保存 32 支本机笔刷。'
              : '笔刷只保存材质图，不改变目标轮廓。')}
      </p>
    </Foldout>
  );
}

type Props = {
  region: PlanRegion;
  preview?: PlanPreview;
  error?: string;
  onChange: (r: PlanRegion) => void;
};
export function MaterialWorkbench({ region, preview, error, onChange }: Props) {
  const [selection, setSelected] = useState('slope');
  const standby = useMemo(() => ({ ...slopePreset(), enabled: false }), []);
  const graph = region.graph ?? standby;
  const change = (g: MaterialGraph) => onChange({ ...region, graph: g });
  const patch = (p: Partial<FixedMaterialGraph>) => {
    if (graph.version === 1)
      change({ ...graph, enabled: region.graph ? graph.enabled : true, ...p });
  };
  const node =
    graph.version === 2
      ? (graph.nodes.find((n) => n.id === selection) ?? graph.nodes[0]!)
      : undefined;
  const selected = node?.id ?? (Object.hasOwn(surfaceNodes, selection) ? selection : 'slope');
  const remove = () => {
    if (graph.version !== 2 || !node || node.kind === 'output') return;
    const next = removeNode(graph, node.id);
    const neighbor = graph.edges.find(([from]) => from === node.id)?.[1];
    setSelected(neighbor ?? next.nodes.find((n) => n.kind === 'output')!.id);
    change(next);
  };
  const direct =
    graph.version === 1 && graph.edges.some(([a, b]) => a === 'range' && b === 'palette');
  const stats = preview?.stats;
  const range =
    region.outer.length +
    ' 个边界点' +
    (region.holes.length ? ' · ' + region.holes.length + ' 洞' : '');
  const output =
    !region.enabled || !graph.enabled
      ? '已停用'
      : stats
        ? '全图覆盖 ' + stats.painted + ' 格'
        : error
          ? '预览不可用'
          : '等待预览';
  const poolInfo = (pool: MaterialPool) => {
    const parts = pool.map((b) => b.weight).filter((n) => n > 0);
    if (!parts.length) return '保留原地面';
    if (parts.length === 1) return '只铺一种方块';
    if (parts.length <= 2) return '混合比例 ' + parts.join(' ∶ ');
    return parts.length + ' 项 · 共 ' + parts.reduce((a, b) => a + b, 0) + ' 份';
  };
  function detail(n: MaterialNode) {
    switch (n.kind) {
      case 'height':
        return '读取每格海拔';
      case 'range':
        return range;
      case 'slope':
        return '坡度 ≥ ' + n.min + '°';
      case 'altitude':
        return 'Y ' + n.min + ' ~ ' + n.max;
      case 'noise':
        return n.scale + ' 格 · 稀疏度 ' + n.threshold;
      case 'invert':
        return '改选剩余部分';
      case 'mix':
        return operations[n.op];
      case 'palette':
        return poolInfo(n.pool);
      case 'output':
        return output;
    }
  }
  const details: Record<string, string> =
    graph.version === 2
      ? Object.fromEntries(graph.nodes.map((n) => [n.id, detail(n)]))
      : {
          height: '读取每格海拔',
          slope: graph.bypass || direct ? '已跳过筛选' : '坡度 ≥ ' + graph.minSlope + '°',
          range,
          mask: direct ? '已跳过' : graph.bypass ? '只用圈选区域' : '区域内符合坡度',
          palette: poolInfo(graph.pool),
          output,
        };
  const signature =
    graph.version === 1 ? 'fixed' : graph.nodes.map((n) => n.id + ':' + n.kind).join(',');
  return (
    <div className="wp-body mg-workbench">
      <div className="mg-left">
        <GraphCanvas
          key={signature}
          regionId={region.id}
          remove={graph.version === 2 && node?.kind !== 'output' ? remove : undefined}
          graph={graph}
          info={details}
          selected={selected}
          select={setSelected}
          onChange={(g) => change({ ...g, enabled: region.graph ? g.enabled : true })}
          error={error}
        />
        <div
          className="mg-report"
          role="status"
          data-painted={stats?.painted}
          data-trees={stats?.trees}
          data-recomputed={stats?.recomputedPages}
          data-reused={stats?.reusedPages}
        >
          {error ? (
            <span className="wp-warning">{graphMessage(error, graph)}</span>
          ) : !preview ? (
            '正在更新地形预览…'
          ) : stats ? (
            <span
              title={`本次更新 ${stats.recomputedPages} 个地块，沿用 ${stats.reusedPages} 个地块`}
            >
              全图覆盖 <b>{stats.painted}</b> 格 · 树木 {stats.trees} 棵
            </span>
          ) : (
            '当前预览未提供材质统计'
          )}
          {stats && (stats.plants !== undefined || stats.decorations !== undefined) && (
            <span className="mg-coverage">
              {' '}
              · 植物 {stats.plants ?? 0} · 装饰 {stats.decorations ?? 0}
            </span>
          )}
          {preview?.diagnostics?.map((d, i) => (
            <div className="wp-warning" key={i}>
              {graphMessage(d, graph)}
            </div>
          ))}
        </div>
      </div>
      <div className="wp-inspector mg-inspector">
        <div className="mg-row mg-buttons">
          <ToolButton
            label="启用材质图"
            icon={Power}
            active={graph.enabled}
            onClick={() => change({ ...graph, enabled: !graph.enabled })}
          />
          {graph.version === 1 && (
            <ToolButton
              label="跳过坡度筛选"
              icon={Blend}
              active={graph.bypass}
              disabled={direct}
              title={direct ? '已使用整个圈选区域' : '暂时不看坡度，保留原来的角度'}
              onClick={() => patch({ bypass: !graph.bypass })}
            />
          )}
        </div>
        {!region.enabled && <p className="wp-warning">当前区域已停用，请返回地图启用。</p>}
        {!graph.enabled && (
          <p>
            {region.graph
              ? '材质图已停用，参数保留。'
              : '启用材质图或调整设置，给这个区域铺上方块。'}
          </p>
        )}
        {graph.version === 1 ? (
          <>
            <div className="mg-buttons mg-row">
              <ToolButton
                label="升级为可编辑图"
                icon={Plus}
                disabled={!!graphIssue(graph)}
                title="保留现有参数与连线，支持添加、删除和组合节点"
                onClick={() =>
                  change(editableGraph({ ...graph, enabled: region.graph ? graph.enabled : true }))
                }
              />
              <span>固定节点</span>
            </div>
            <Foldout label={'节点 · ' + surfaceNodes[selected as SurfaceNode]}>
              <NodeHelp kind={selected as SurfaceNode} />
              <Integer
                label="最小坡度 °"
                value={graph.minSlope}
                max={90}
                update={(minSlope) => patch({ minSlope })}
              />
              <Integer
                label="随机种子"
                value={graph.seed}
                max={MAX_SEED}
                update={(seed) => patch({ seed })}
              />
            </Foldout>
            <PoolEditor pool={graph.pool} patch={patch} />
          </>
        ) : (
          node && (
            <>
              <EditableInspector
                graph={graph}
                node={node}
                select={setSelected}
                remove={remove}
                change={change}
              />
              {node.kind === 'palette' && (
                <PoolEditor
                  key={node.id}
                  pool={node.pool}
                  patch={({ pool }) =>
                    change({
                      ...graph,
                      nodes: graph.nodes.map((n) => (n.id === node.id ? { ...node, pool } : n)),
                    })
                  }
                />
              )}
            </>
          )
        )}
        <BrushLibrary
          graph={graph}
          change={(g) => {
            setSelected(
              g.version === 1
                ? 'slope'
                : (g.nodes.find((n) => n.kind === 'noise' || n.kind === 'altitude')?.id ??
                    g.nodes[0]!.id),
            );
            change(g);
          }}
        />
        <div className="mg-row mg-buttons">
          {graph.version === 1 && (
            <ToolButton
              label="恢复连线"
              icon={Link2}
              onClick={() => patch({ edges: slopePreset().edges })}
            />
          )}
          <ToolButton
            label="重置材质图"
            icon={RotateCcw}
            onClick={() => {
              setSelected('slope');
              change(graph.version === 2 ? editableGraph(slopePreset()) : slopePreset());
            }}
          />
        </div>
      </div>
    </div>
  );
}
