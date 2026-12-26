import type { GridPoint, PlanDocument, PlanPreview, PlanRegion } from '../types';
import { useState } from 'react';
import { Foldout, Property, ToolButton } from '@owf/ui';
import {
  ArrowLeft,
  ArrowRight,
  MountainSnow,
  Pickaxe,
  TreePine,
  Trash2,
  Layers,
  Lock,
  Unlock,
} from 'lucide-react';
import type { PlanNature, PlanSweep } from '@owf/client';
import { Integer } from '../region-controls';
import { PathEditor } from './path';
import { ShoreControls, ShoreRisk } from './shore';
import { bindForest, defaults, moveMountain, nearestTree, suggestPath, westBank } from './model';
import './nature.css';

export interface NatureProps {
  doc: PlanDocument;
  active?: PlanRegion;
  preview?: PlanPreview;
  picked?: GridPoint;
  locked: boolean;
  onChange: (doc: PlanDocument) => void;
}

export function NatureTools({ doc, active, picked, preview, locked, onChange }: NatureProps) {
  const [notice, setNotice] = useState('');
  const [target, setTarget] = useState<number>();
  const n = doc.nature ?? defaults(),
    r = preview?.nature;
  const mountains = doc.regions.filter((a) => a.kind === 'mountain');
  const forests = doc.regions.filter((a) => a.kind === 'forest');
  const reserves = doc.regions.filter((a) => a.kind === 'reserve');
  const mountain =
    mountains.find((a) => a.id === target) ??
    mountains.find((a) => a.id === active?.id) ??
    mountains[0];
  const tree = preview && nearestTree(preview, n.keep, picked ?? [-50, -18]);
  const change = (d: PlanDocument) => {
    setNotice('');
    onChange(d);
  };
  const patch = (delta: Partial<PlanNature>) => change({ ...doc, nature: { ...n, ...delta } });
  const setPath = (sweep?: PlanSweep) => {
    if (sweep) {
      patch({ sweep });
      return;
    }
    const next = { ...n };
    delete next.sweep;
    change({ ...doc, nature: next });
  };
  const start = (mode: PlanSweep['mode']) => {
    const path = preview && suggestPath(preview, mode, picked);
    if (path) setPath(path);
    else setNotice('附近没有可用的干燥地带，请调整预留区、水面或林区。');
  };
  const sample = westBank(doc);
  return (
    <fieldset disabled={locked} className="tn-panel" aria-label="地形与生态工具">
      <div
        className="tn-report"
        role="status"
        data-nature-cut={r?.cut}
        data-nature-filled={r?.filled}
        data-nature-reeds={r?.reeds.length}
        data-nature-pinned={r?.pinned.length}
        data-nature-conflicts={r?.conflicts.length}
      >
        {!preview ? (
          '等待当前地表…'
        ) : r ? (
          <>
            <b>
              挖 {r.cut} · 填 {r.filled} 格
            </b>
            {' · '}芦苇 {r.reeds.length} · 保留树 {r.pinned.length}
            <div>只读候选 · 保存草稿不会写入世界</div>
          </>
        ) : (
          '选择工具，在规划草稿中预览'
        )}
        {r?.conflicts.length ? (
          <div className="wp-warning">
            存在 {r.conflicts.length} 处冲突，暂停三维与副本。{r.conflicts[0]}
          </div>
        ) : null}
        {r && r.conflicts.length > 1 && (
          <details>
            <summary>查看其余 {r.conflicts.length - 1} 处冲突</summary>
            {r.conflicts.slice(1).map((message, i) => (
              <div key={i}>{message}</div>
            ))}
          </details>
        )}
        {preview && <ShoreRisk key={picked?.join(',')} preview={preview} picked={picked} />}
        {notice && <div className="wp-warning">{notice}</div>}
      </div>
      <Foldout label="局部挖填">
        <div className="tn-row">
          <ToolButton
            icon={Pickaxe}
            label="建议隧道"
            active={n.sweep?.mode === 'cut'}
            disabled={!preview}
            onClick={() => start('cut')}
          />
          <ToolButton
            icon={Layers}
            label="建议填筑"
            active={n.sweep?.mode === 'fill'}
            disabled={!preview}
            onClick={() => start('fill')}
          />
        </div>
        {n.sweep ? (
          <PathEditor path={n.sweep} picked={picked} preview={preview} change={setPath} />
        ) : (
          <p>在地图单击选位置，或自动寻找附近的干燥坡面。每次保留一条路径，可移动或撤销。</p>
        )}
      </Foldout>
      <Foldout label="林区绑定与岸线">
        {forests.length === 0 && <p>先在地图圈出森林，或载入西岸练习。</p>}
        {forests.map((f) => {
          const binding = n.bindings.find((b) => b.forest === f.id);
          const m = mountains.find((a) => a.id === binding?.mountain);
          return (
            <Property key={f.id} label={f.name}>
              <select
                aria-label={f.name + '的位置绑定'}
                value={binding?.mountain ?? ''}
                onChange={(e) =>
                  change(
                    bindForest(
                      doc,
                      f.id,
                      e.target.value === '' ? undefined : Number(e.target.value),
                    ),
                  )
                }
              >
                <option value="">固定世界位置</option>
                {binding && !m && <option value={binding.mountain}>目标已移除</option>}
                {mountains.map((a) => (
                  <option key={a.id} value={a.id}>
                    随 {a.name}
                  </option>
                ))}
              </select>
              {m && binding && (
                <small>
                  随山偏移 X {m.outer[0]![0] - binding.origin[0]} · Z{' '}
                  {m.outer[0]![1] - binding.origin[1]}
                </small>
              )}
            </Property>
          );
        })}
        {n.bindings
          .filter((b) => !forests.some((f) => f.id === b.forest))
          .map((b) => (
            <button key={b.forest} type="button" onClick={() => change(bindForest(doc, b.forest))}>
              解除失效林区 #{b.forest}
            </button>
          ))}
        {mountain && (
          <>
            <Property label="移动山体">
              <select
                aria-label="移动山体"
                value={mountain.id}
                onChange={(e) => setTarget(Number(e.target.value))}
              >
                {mountains.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Property>
            <div className="tn-row">
              {([-32, 32] as const).map((dx) => {
                const next = moveMountain(doc, mountain.id, dx);
                return (
                  <ToolButton
                    key={dx}
                    icon={dx < 0 ? ArrowLeft : ArrowRight}
                    label={dx < 0 ? '西移 32 格' : '东移 32 格'}
                    disabled={!next}
                    onClick={() => next && change(next)}
                  />
                );
              })}
            </div>
          </>
        )}
        <ShoreControls
          regions={doc.regions}
          active={active}
          change={(lake) =>
            change({ ...doc, regions: doc.regions.map((a) => (a.id === lake.id ? lake : a)) })
          }
        />
        <Integer
          label="芦苇密度 %"
          value={n.reeds}
          max={100}
          update={(reeds) => patch({ reeds })}
        />
        <p>按最终岸线放置甘蔗，限紧邻同高水面的草地、泥土或沙子。林区孔洞保留为空地。</p>
      </Foldout>
      <Foldout label="保留树与广场">
        <div className="tn-row">
          <ToolButton
            label="保留附近树"
            icon={TreePine}
            disabled={!tree || n.keep.length >= 64}
            onClick={() => tree && patch({ keep: [...n.keep, tree] })}
          />
          {tree && (
            <span>
              X {tree[0]} · Z {tree[2]}
            </span>
          )}
        </div>
        <p>保留树固定在原坐标和地面高度。点选地图可换目标，地面变化时需复核。</p>
        {n.keep.map(([x, y, z], i) => (
          <div key={x + ',' + z} className="tn-row">
            <span>
              保留树 · {x} / {y} / {z}
            </span>
            <ToolButton
              compact
              label={'解除保留树' + (i + 1)}
              icon={Trash2}
              onClick={() => patch({ keep: n.keep.filter((_, j) => j !== i) })}
            />
          </div>
        ))}
        {reserves.map((a) => {
          const checked = n.locks.includes(a.id);
          return (
            <div className="tn-row" key={a.id}>
              <ToolButton
                label={(checked ? '解锁' : '锁定') + a.name}
                active={checked}
                icon={checked ? Lock : Unlock}
                disabled={!checked && !a.enabled}
                onClick={() =>
                  patch({ locks: checked ? n.locks.filter((i) => i !== a.id) : [...n.locks, a.id] })
                }
              />
            </div>
          );
        })}
        {n.locks
          .filter((i) => !reserves.some((a) => a.id === i))
          .map((i) => (
            <button
              type="button"
              key={i}
              onClick={() => patch({ locks: n.locks.filter((j) => j !== i) })}
            >
              解除失效锁定 #{i}
            </button>
          ))}
      </Foldout>
      <div className="tn-row">
        <ToolButton
          label="载入西岸练习"
          icon={MountainSnow}
          disabled={!sample}
          onClick={() => {
            if (sample) {
              setTarget(sample.nature?.bindings.at(-1)?.mountain);
              change(sample);
            }
          }}
        />
      </div>
      <p>
        {!sample
          ? '需要 5 个可用区域。'
          : doc.city
            ? '添加 5 个西岸练习区域，保留现有城区、道路和素材，可撤销。'
            : '替换地形与生态草稿，保留现有预留区和道路，可撤销。'}
      </p>
    </fieldset>
  );
}
