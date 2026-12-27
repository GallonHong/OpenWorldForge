import { Detachable } from './workspace/Detachable';
import { useState } from 'react';
import { Crosshair, Route, RotateCcw } from 'lucide-react';
import type { EditAction, XYZ } from '@owf/client';
import { Foldout, ToolButton } from '@owf/ui';
import {
  defaultRoad,
  roadPreset,
  roadSection,
  type RoadReport,
  type RoadSpec,
} from '../../../packages/client/src/road-profile';
import {
  STYLE_PRESET_OPTIONS,
  presetRoles,
  resolveRoadStyleFields,
  type StylePresetId,
  type MaterialRole,
} from '../../../packages/client/src/road-styles';
import { StyleInheritancePanel } from './road-styles/StyleInheritancePanel';
import { CrossSectionPreview } from './road-styles/CrossSectionPreview';
import './road-styles/road-styles.css';
import './infrastructure.css';
import { BridgeCheck } from './BridgeCheck';

export function RoadPanel({
  token,
  box,
  report,
  busy,
  pending,
  hit,
  min,
  max,
  run,
}: {
  token: number;
  box?: import('@owf/client').Selection | null;
  report?: RoadReport;
  busy: boolean;
  pending: boolean;
  hit?: XYZ;
  min: XYZ;
  max: XYZ;
  run: (a: EditAction) => void;
}) {
  const [draft, set] = useState<RoadSpec>();
  const origin: XYZ = [
    Math.floor((min[0] + max[0]) / 2),
    min[1],
    Math.floor((min[2] + max[2]) / 2),
  ];
  const s = draft ?? report?.spec ?? defaultRoad(origin);
  const update = (change: Partial<RoadSpec>) => set({ ...s, ...change });
  const approved = report && (!draft || sameProfile(s, report.spec)) ? report : undefined;
  const plan = roadSection(s, approved);
  const resolution = resolveRoadStyleFields(s.layers);
  if (approved)
    for (const field of Object.values(resolution.fields)) {
      const [source, value] = approved.fields[field.role];
      if (field.source !== source || field.value !== value)
        return <p role="alert">道路预设与会话材料不一致，请重新载入工程</p>;
    }
  const changeRole = (level: 'locked' | 'instance', role: MaterialRole, value?: string) => {
    const layer = { ...s.layers[level] };
    if (value === undefined) delete layer[role];
    else layer[role] = value;
    update({ layers: { ...s.layers, [level]: layer } });
  };
  const updateVec = (
    key: 'center' | 'outer' | 'rise' | 'drift' | 'approaches',
    i: number,
    v: number,
  ) => {
    const arr = [...s[key]];
    arr[i] = v;
    update({ [key]: arr });
  };
  const vec = (
    label: string,
    key: 'center' | 'outer' | 'rise' | 'drift' | 'approaches',
    axes: string[],
    low: number,
    high: number,
  ) => (
    <div className="infra-vector">
      <span>{label}</span>
      {s[key].map((v, i) => (
        <label key={i}>
          {axes[i]}
          <input
            type="number"
            aria-label={label + axes[i]}
            min={low}
            max={high}
            value={v}
            onChange={(e) =>
              updateVec(key, i, Math.max(low, Math.min(high, Math.trunc(Number(e.target.value)))))
            }
          />
        </label>
      ))}
    </div>
  );
  const detachableContent = (
    <Foldout label="道路与桥面" initial={false}>
      <div className="infra">
        <fieldset disabled={busy || pending}>
          <div className="edit-row">
            <select
              aria-label="道路预设"
              value={roadPreset(s)}
              onChange={(e) =>
                update({
                  layers: { ...s.layers, road: presetRoles(e.target.value as StylePresetId) },
                })
              }
            >
              {Object.entries(STYLE_PRESET_OPTIONS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <ToolButton
              compact
              icon={Crosshair}
              label="拾取桥面中心"
              disabled={!hit}
              onClick={() => hit && update({ center: hit })}
            />
            <ToolButton
              compact
              label="恢复已应用道路"
              icon={RotateCcw}
              onClick={() => set(undefined)}
            />
          </div>
          {vec('桥面中心', 'center', ['X', 'Y', 'Z'], -30000000, 30000000)}
          {vec('横断面', 'outer', ['左', '车', '右'], 1, 63)}
          <div className="infra-vector">
            {(
              [
                ['半跨', 'half_span', 512],
                ['桥洞净宽', 'opening', 189],
              ] as const
            ).map(([label, k, limit]) => (
              <label key={k}>
                {label}
                <input
                  aria-label={label}
                  type="number"
                  min={1}
                  max={limit}
                  value={s[k]}
                  onChange={(e) =>
                    update({
                      [k]: Math.min(limit, Math.max(1, Math.trunc(Number(e.target.value)))),
                    })
                  }
                />
              </label>
            ))}
          </div>
          {vec('引道长度', 'approaches', ['北', '南'], 0, 500)}
          <details>
            <summary>端点与路面</summary>
            {vec('横移', 'drift', ['北', '南'], -500, 500)}
            <label>
              <input
                type="checkbox"
                checked={s.follow}
                onChange={(e) => update({ follow: e.target.checked })}
              />
              端点采样地面
            </label>
            {!s.follow && vec('升降', 'rise', ['北', '南'], -500, 500)}
            <label>
              <input
                type="checkbox"
                checked={s.build}
                onChange={(e) => update({ build: e.target.checked })}
              />
              允许在已知空气中新建路面
            </label>
          </details>
          <p className="rs-meta">
            沿 +Z 铺装，含桥头共 {s.half_span * 2 + 1}{' '}
            格。仅更新路面、步道、标线与已有边灯，保留手改。
          </p>
          <BridgeCheck token={token} spec={s} box={box} update={update} run={run} />
          <ToolButton
            icon={Route}
            label={s.join ? '预览桥梁接驳' : '预览道路'}
            disabled={!plan.ok || !resolution.ok}
            onClick={() => run({ action: 'road', op: s })}
          />
          <p className="rs-summary" role="status">
            {approved
              ? `会话断面 · ${approved.changed} 格 · ${approved.pages} 页 · 保留 ${approved.preserved} 格`
              : '断面草稿 · 等待会话检查'}
          </p>
          <CrossSectionPreview
            plan={plan}
            onToggleMirror={() => update({ mirrored: !s.mirrored })}
          />
          <StyleInheritancePanel
            resolution={resolution}
            onToggleLock={(r) =>
              changeRole(
                'locked',
                r,
                resolution.fields[r].locked ? undefined : (resolution.fields[r].value ?? undefined),
              )
            }
            onSetExplicitNone={(r) => changeRole('instance', r, 'none')}
            onResetInstance={(r) => changeRole('instance', r)}
          />
        </fieldset>
      </div>
    </Foldout>
  );
  return (
    <Detachable id="roads" title="道路与桥面">
      {detachableContent}
    </Detachable>
  );
}
function sameProfile(a: RoadSpec, b: RoadSpec) {
  const { layers: la, join: ja, ...aa } = a,
    { layers: lb, join: jb, ...bb } = b;
  return (
    ja?.mode === jb?.mode &&
    ja?.water_y === jb?.water_y &&
    Object.keys({ ...ja?.south, ...jb?.south }).every(
      (k) => ja?.south[k as MaterialRole] === jb?.south[k as MaterialRole],
    ) &&
    (Object.keys(aa) as (keyof typeof aa)[]).every((k) => String(aa[k]) === String(bb[k])) &&
    Object.keys({ ...la, ...lb }).every((k) => {
      const level = k as keyof typeof la;
      return Object.keys({ ...la[level], ...lb[level] }).every(
        (r) => la[level]?.[r as MaterialRole] === lb[level]?.[r as MaterialRole],
      );
    })
  );
}
