import { useMemo, useState } from 'react';
import { Blend, Brush, Link2, Plus, Power, RotateCcw, Trash2 } from 'lucide-react';
import { Foldout, Property, ToolButton } from '@owf/ui';
import {
  slopePreset,
  surfaceMaterials,
  surfaceNodes,
  type SurfaceMaterial,
  type MaterialGraph,
  type PlanRegion,
  type PlanPreview,
  type SurfaceNode,
} from '@owf/client';
import { Integer } from '../world-planning/region-controls';
import { MAX_SEED } from '../world-planning/plan-edit';
import { GraphCanvas } from './GraphCanvas';
import { brushKey, issueFor, presets, readBrushes, type Brush as BrushPreset } from './graph-model';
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
        <select
          aria-label="选择材质预设"
          value={choice}
          onChange={(e) => {
            const key = e.target.value;
            const brush = key.startsWith('p')
              ? presets[Number(key.slice(1))]
              : library.items[Number(key.slice(1))];
            if (brush) {
              change(structuredClone({ ...brush.graph, enabled: true }));
              setMessage('已套用 · ' + brush.name);
              setChoice(key);
            }
          }}
        >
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
            !!issueFor(graph.edges)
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
  const [selected, setSelected] = useState<SurfaceNode>('slope');
  const standby = useMemo(() => ({ ...slopePreset(), enabled: false }), []);
  const graph = region.graph ?? standby;
  const change = (g: MaterialGraph) => onChange({ ...region, graph: g });
  const patch = (p: Partial<MaterialGraph>) =>
    change({ ...graph, enabled: region.graph ? graph.enabled : true, ...p });
  const pool = graph.pool;
  const direct = graph.edges.some(([a, b]) => a === 'range' && b === 'palette');
  const stats = preview?.stats;
  const details: Record<SurfaceNode, string> = {
    height: '高程 · 格',
    slope: graph.bypass || direct ? '已旁路' : '坡度 ≥ ' + graph.minSlope + '°',
    range: region.outer.length + ' 点 · ' + region.holes.length + ' 洞',
    mask: direct ? '未接入选块' : graph.bypass ? '仅使用范围' : '范围 × 坡度',
    palette: pool.length + ' 项 · 权重 ' + pool.reduce((n, b) => n + b.weight, 0),
    output:
      !region.enabled || !graph.enabled
        ? '已停用'
        : stats
          ? '全图 ' + stats.painted + ' 列'
          : '等待预览',
  };
  return (
    <div className="wp-body mg-workbench">
      <div className="mg-left">
        <GraphCanvas
          graph={graph}
          info={details}
          selected={selected}
          select={setSelected}
          onChange={(g) => change({ ...g, enabled: region.graph ? g.enabled : true })}
          error={error}
        />
        <div className="mg-report" role="status">
          {error ? (
            <span className="wp-warning">{error}</span>
          ) : !preview ? (
            '正在更新地形预览…'
          ) : stats ? (
            `全图 · 材质 ${stats.painted} 列 · 树位 ${stats.trees} · 重算 ${stats.recomputedPages} 页 · 复用 ${stats.reusedPages} 页`
          ) : (
            '当前预览未提供材质统计'
          )}
          {preview?.diagnostics?.map((d, i) => (
            <div className="wp-warning" key={i}>
              {d}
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
            onClick={() => patch({ enabled: !graph.enabled })}
          />
          <ToolButton
            label="旁路坡度"
            icon={Blend}
            active={graph.bypass}
            disabled={direct}
            title={direct ? '范围已直接接入选块' : '跳过坡度筛选，保留当前阈值'}
            onClick={() => patch({ bypass: !graph.bypass })}
          />
        </div>
        {!region.enabled && <p className="wp-warning">当前区域已停用，请返回地图启用。</p>}
        {!graph.enabled && (
          <p>
            {region.graph ? '材质图已停用，参数保留。' : '启用图或修改参数，即可为该区域添加材质。'}
          </p>
        )}
        <Foldout label={'节点 · ' + surfaceNodes[selected]}>
          {selected === 'height' && <p>从规划地形读取地表高度，不改变基础地形。</p>}
          {selected === 'range' && <p>使用「{region.name}」的边界与孔洞，返回地图可拖点或扣洞。</p>}
          {selected === 'mask' && <p>将区域范围与坡度筛选合并。可将区域范围直接连接至加权选块。</p>}
          {selected === 'output' && <p>地表候选保留在规划草稿内，返回地图可查看材质分布。</p>}
          <Integer
            label="最小坡度 °"
            value={graph.minSlope}
            max={90}
            update={(minSlope) => patch({ minSlope })}
          />
          <Integer
            label="材质种子"
            value={graph.seed}
            max={MAX_SEED}
            update={(seed) => patch({ seed })}
          />
        </Foldout>
        <Foldout label={`材质池 · ${pool.length} / 8`}>
          {pool.map((entry, i) => (
            <div key={i} className="mg-row mg-pool">
              <i style={{ background: surfaceMaterials[entry.id][1] }} />
              <select
                aria-label={'材质 ' + (i + 1)}
                value={entry.id}
                onChange={(e) =>
                  patch({
                    pool: pool.map((b, j) =>
                      i === j ? { ...b, id: e.target.value as SurfaceMaterial } : b,
                    ),
                  })
                }
              >
                {Object.entries(surfaceMaterials).map(([id, [name]]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
              <input
                aria-label={'权重 ' + (i + 1)}
                type="number"
                min={0}
                max={1000}
                required
                value={entry.weight}
                onChange={(e) => {
                  const weight = e.target.valueAsNumber;
                  if (e.target.validity.valid)
                    patch({ pool: pool.map((b, j) => (i === j ? { ...b, weight } : b)) });
                }}
              />
              <ToolButton
                compact
                label={'移除材质 ' + (i + 1)}
                icon={Trash2}
                onClick={() => patch({ pool: pool.filter((_, j) => j !== i) })}
              />
            </div>
          ))}
          {!pool.some((p) => p.weight > 0) && (
            <p className="wp-warning">没有正权重，保留原地表。</p>
          )}
          <div className="mg-row mg-buttons">
            <ToolButton
              label="添加材质"
              icon={Plus}
              disabled={pool.length >= 8}
              onClick={() => patch({ pool: [...pool, { id: 'minecraft:cobblestone', weight: 1 }] })}
            />
            <span>权重 0–1000</span>
          </div>
        </Foldout>
        <BrushLibrary graph={graph} change={change} />
        <div className="mg-row mg-buttons">
          <ToolButton
            label="恢复连线"
            icon={Link2}
            onClick={() => patch({ edges: slopePreset().edges })}
          />
          <ToolButton label="重置材质图" icon={RotateCcw} onClick={() => change(slopePreset())} />
        </div>
      </div>
    </div>
  );
}
