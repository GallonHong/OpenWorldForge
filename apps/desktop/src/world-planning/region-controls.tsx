import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Foldout, Property, ToolButton } from '@owf/ui';
import { slopePreset } from '@owf/client';
import {
  Brush,
  Route,
  CircleDashed,
  Dices,
  LandPlot,
  Mountain,
  Power,
  Trash2,
  Trees,
  Waves,
} from 'lucide-react';
import { labels, MAX_REGIONS, MAX_SEED, MAX_VERTICES } from './plan-edit';
import type { PlanDocument, PlanKind, PlanRegion } from './types';

export const tools = {
  mountain: Mountain,
  lake: Waves,
  forest: Trees,
  reserve: LandPlot,
  road: Route,
  material: Brush,
};

function finishInput(e: KeyboardEvent<HTMLInputElement>) {
  if (e.nativeEvent.isComposing) return;
  if (e.key === 'Escape') e.currentTarget.value = e.currentTarget.defaultValue;
  else if (e.key !== 'Enter') return;
  e.preventDefault();
  e.stopPropagation();
  const owner = e.currentTarget.closest<HTMLElement>('.wp-editor');
  owner?.focus({ preventScroll: true });
}

type IntegerProps = {
  label: string;
  value: number;
  min?: number;
  max: number;
  update: (n: number) => void;
};
export function Integer({ label, value, min = 0, max, update }: IntegerProps) {
  const [error, setError] = useState(false);
  return (
    <Property label={label}>
      <input
        key={value}
        aria-label={label}
        type="number"
        defaultValue={value}
        min={min}
        max={max}
        required
        title={`整数 ${min}–${max}，按回车确认`}
        onKeyDown={finishInput}
        onBlur={(e) => {
          const input = e.currentTarget;
          setError(!input.validity.valid);
          if (!input.validity.valid) input.value = String(value);
          else if (input.valueAsNumber !== value) update(input.valueAsNumber);
        }}
      />
      {max === MAX_SEED && (
        <ToolButton
          compact
          label={'更换' + label}
          icon={Dices}
          onClick={() => update(crypto.getRandomValues(new Uint32Array(1))[0]!)}
        />
      )}
      {error && (
        <small role="alert">
          请输入 {min}–{max} 的整数
        </small>
      )}
    </Property>
  );
}

type Controls = {
  doc: PlanDocument;
  active?: PlanRegion;
  locked: boolean;
  onSelect: (id: number) => void;
  onUpdate: (r: PlanRegion) => void;
  onSeed: (seed: number) => void;
  onDelete: () => void;
  onHole: () => void;
};

export function RegionControls({
  doc,
  active,
  locked,
  onSelect,
  onUpdate,
  onSeed,
  onDelete,
  onHole,
}: Controls) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = list.current;
    const row = host?.querySelector<HTMLElement>('[data-selected="true"]');
    if (!host || !row) return;
    const dy = row.getBoundingClientRect().top - host.getBoundingClientRect().top;
    if (dy < 0) host.scrollTop += dy;
    else if (dy + row.offsetHeight > host.clientHeight)
      host.scrollTop += dy + row.offsetHeight - host.clientHeight;
  }, [active?.id]);
  const patch = (change: Partial<PlanRegion>) => {
    if (active) onUpdate({ ...active, ...change });
  };
  const points = active ? active.outer.length + active.holes.flat().length : 0;
  const full = active && (active.holes.length >= 16 || points > MAX_VERTICES - 3);
  return (
    <fieldset className="wp-inspector" disabled={locked} aria-label="区域管理">
      <div className="wp-list-header">
        <strong>规划区域</strong>
        <span>
          {doc.regions.filter((r) => r.enabled).length} 启用 · {doc.regions.length} / {MAX_REGIONS}
        </span>
        <ToolButton
          compact
          icon={Trash2}
          label="删除区域"
          shortcut="Delete"
          disabled={!active}
          onClick={onDelete}
        />
      </div>
      <div className="wp-regions" ref={list}>
        {doc.regions.map((r) => {
          const Icon = tools[r.kind];
          return (
            <div key={r.id} data-kind={r.kind} data-selected={r === active} className="wp-region">
              <ToolButton
                compact
                icon={Power}
                label={`${r.enabled ? '停用' : '启用'}${r.name}`}
                aria-pressed={r.enabled}
                onClick={() => onUpdate({ ...r, enabled: !r.enabled })}
              />
              <button
                type="button"
                aria-pressed={r === active}
                title={r.name}
                onClick={() => onSelect(r.id)}
              >
                <Icon aria-hidden="true" />
                <span>{r.name}</span>
                <small>{r.enabled ? labels[r.kind] : '已停用'}</small>
              </button>
            </div>
          );
        })}
        {!doc.regions.length && <p>选择上方的地貌工具，点画第一个区域。</p>}
      </div>
      {active && (
        <Foldout key={active.id} label="区域属性">
          <Property label="名称">
            <input
              key={active.id + ':' + active.name}
              aria-label="区域名称"
              defaultValue={active.name}
              maxLength={48}
              onKeyDown={finishInput}
              onBlur={(e) => {
                const name = e.currentTarget.value.trim() || active.name;
                e.currentTarget.value = name;
                if (name !== active.name) patch({ name });
              }}
            />
          </Property>
          <Property label="用途">
            <select
              aria-label="区域用途"
              value={active.kind}
              onChange={(e) => {
                const kind = e.target.value as PlanKind;
                patch({
                  kind,
                  ...(kind === 'material' && !active.graph ? { graph: slopePreset() } : {}),
                });
              }}
            >
              {Object.entries(labels).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </Property>
          {active.kind === 'mountain' && (
            <Integer
              label="山高（格）"
              value={active.height}
              min={1}
              max={80}
              update={(height) => patch({ height })}
            />
          )}
          {active.kind === 'lake' && (
            <>
              <Integer
                label="水位 Y"
                value={active.level}
                min={40}
                max={120}
                update={(level) => patch({ level })}
              />
              <Integer
                label="开挖深度"
                value={active.depth}
                min={1}
                max={32}
                update={(depth) => patch({ depth })}
              />
            </>
          )}
          {active.kind === 'forest' && (
            <Integer
              label="密度（%）"
              value={active.density}
              max={100}
              update={(density) => patch({ density })}
            />
          )}
          {active.kind === 'road' && <p>只标记道路避让带，不铺路。林木会避开该范围。</p>}
          {active.kind === 'forest' && <p>树位避让水面、道路和城镇预留。扣洞可留出林间空地。</p>}
          {active.kind === 'material' && <p>在「材质图」中选笔刷，只替换合适的地表。</p>}
          {active.kind === 'reserve' && <p>只划定预留范围，不平整地面或建房。</p>}
          <Property label="边界模式">
            <select
              aria-label="边界模式"
              value={active.boundary}
              onChange={(e) => patch({ boundary: e.target.value as PlanRegion['boundary'] })}
            >
              <option value="natural">自然生成</option>
              <option value="bounded">轮廓约束</option>
              <option value="exact">精确约束</option>
            </select>
          </Property>
          {active.boundary !== 'exact' && (
            <Integer
              label="偏移上限"
              value={active.deviation}
              max={12}
              update={(deviation) => patch({ deviation })}
            />
          )}
          <Integer
            label="过渡（格）"
            value={active.feather}
            max={32}
            update={(feather) => patch({ feather })}
          />
          <Integer
            label="区域种子"
            value={active.seed}
            max={MAX_SEED}
            update={(seed) => patch({ seed })}
          />
          <Property label="轮廓">
            <span>
              {points} 点 · {active.holes.length} 洞
            </span>
            <ToolButton
              label="扣洞"
              title={full ? '已达孔洞或顶点上限' : '在所选区域内点画孔洞'}
              icon={CircleDashed}
              disabled={!!full}
              onClick={onHole}
            />
          </Property>
          {active.holes.map((ring, i) => (
            <Property key={i} label={'孔洞 ' + (i + 1)}>
              {ring.length} 点
              <ToolButton
                compact
                label={'删除孔洞 ' + (i + 1)}
                icon={Trash2}
                onClick={() => patch({ holes: active.holes.filter((h) => h !== ring) })}
              />
            </Property>
          ))}
        </Foldout>
      )}
      <Foldout label="河谷设置">
        <Integer label="世界种子" value={doc.seed} max={MAX_SEED} update={onSeed} />
        <p>独立规划窗口 · 一格对应一列。修改种子会重新计算预览，保留手绘轮廓。</p>
      </Foldout>
    </fieldset>
  );
}
