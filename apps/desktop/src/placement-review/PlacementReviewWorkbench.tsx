import { useState } from 'react';
import { Plus, Upload, Warehouse, X, Search, ScanEye } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import type { Point2, Point3 } from '../../../../packages/client/src/placement-review';
import { SUITABILITY_PRESETS } from '../../../../packages/client/src/suitability';
import {
  defaultPlacementSettings,
  type PlacementReviewWorkbenchProps,
  type PlacementAsset,
  type PlacementReport,
  type PlacementOption,
} from './placement';
import { RouteDiagram } from './RouteDiagram';
import './placement-review.css';

const directions: { name: string; out: Point2 }[] = [
  { name: '北 · −Z', out: [0, -1] },
  { name: '东 · +X', out: [1, 0] },
  { name: '南 · +Z', out: [0, 1] },
  { name: '西 · −X', out: [-1, 0] },
];
const solutions: Record<string, string> = {
  missing_entrance_marker: '缺少入口，请标注门口脚下的地板格。',
  invalid_entrance_marker: '入口无效，请核对外墙边缘、朝向和上方两格净空。',
  stale_request: '工程已变化，请重新计算。',
  invalid_request: '请求无效，请核对资产版本与选区。',
  missing_road_anchor: '缺少道路，请指定已有路面格。',
  missing_data: '地形不完整，请加载缺失范围。',
  cancelled: '搜索已取消，可以重新计算。',
  search_budget_exceeded: '预算耗尽，尚未证明无路。请提高预算或缩小选区。',
  no_solution: '没有可行方案，请调整范围或入口。',
  all_entrances_blocked: '入口均受阻，请换一个入口或调整朝向。',
  coordinate_overflow: '坐标超出范围，请移动选区。',
  protected_conflict: '涉及保护区，请避开锁定位置。',
  manual_conflict: '与手工格冲突，请更换位置。',
  road_locked: '路面已锁定，请另选接入点。',
  water: '路线或地基涉及水域，请移至陆地。',
  outside_range: '超出已知范围，请检查地形覆盖。',
  outside_selection: '超出选区，请扩大或移动选区。',
  unsupported_ground: '地基或路面不适用，请核对支撑和接入点高度。',
  clearance_blocked: '通行净空不足，请换入口或朝向。',
  slope_limit: '坡度超限，请选择更平缓的接入点。',
  no_path: '没有可达路线，请检查障碍与道路端点。',
  earthwork_limit: '挖填量超限，请更换位置。',
};

const validInteger = (n: number) => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647;
function coordinates(at: Point3) {
  return '[' + at.join(', ') + ']';
}
function Vector({
  name,
  at,
  onChange,
}: {
  name: string;
  at: Point3;
  onChange: (p: Point3) => void;
}) {
  return (
    <div className="pr-vector">
      {(['X', 'Y', 'Z'] as const).map((axis, i) => (
        <label key={axis}>
          <b>{axis}</b>
          <input
            type="number"
            step="1"
            value={Number.isFinite(at[i]) ? at[i] : ''}
            aria-label={name + ' ' + axis}
            onChange={(e) => {
              const next: [number, number, number] = [...at];
              next[i] = e.target.valueAsNumber;
              onChange(next);
            }}
          />
        </label>
      ))}
    </div>
  );
}

function issue(
  { scope, settings: s, existingRoads = 0 }: PlacementReviewWorkbenchProps,
  asset?: PlacementAsset,
) {
  if (!scope) return '需要完整的可用选区，请先在场景中框选。';
  if (!asset) return '请先选择仓库及其精确版本。';
  if (!s.entrance) return '请标注入口，坐标相对于仓库最小角。';
  if (s.entrance[1] !== 0) return '当前仅支持入口地板位于仓库底层 Y=0。';
  if (s.entrance.some((v, i) => !validInteger(v) || v < 0 || v >= asset.size[i]!))
    return '入口必须是仓库尺寸范围内的整数坐标。';
  const [x, , z] = s.entrance;
  const [dx, dz] = s.out;
  if (!directions.some((d) => d.out[0] === dx && d.out[1] === dz)) return '请选择有效的入口朝向。';
  if (x + dx >= 0 && x + dx < asset.size[0] && z + dz >= 0 && z + dz < asset.size[2])
    return '入口须位于外墙，朝向仓库外侧。';
  if (!s.road && !existingRoads) return '请指定已有道路的路面格。';
  if (s.road && !s.road.every(validInteger)) return '道路坐标必须为有效整数。';
  if (!Number.isInteger(s.searchBudget) || s.searchBudget < 1 || s.searchBudget > 65536)
    return '搜索预算须为 1 到 65,536 之间的整数。';
  return '';
}

function Settings({
  props,
  asset,
}: {
  props: PlacementReviewWorkbenchProps;
  asset?: PlacementAsset;
}) {
  const {
    assets,
    scope,
    scopeLabel,
    settings: s,
    existingRoads = 0,
    onImport,
    onExample,
    onChange,
    busy,
  } = props;
  const preference = s.weights.id;
  return (
    <fieldset className="pr-settings" disabled={busy}>
      <div className="pr-heading">
        <strong>仓库与范围</strong>
        <div className="pr-row">
          {onImport && <ToolButton compact label="导入仓库" icon={Upload} onClick={onImport} />}
          {onExample && <ToolButton label="示例仓库" icon={Warehouse} onClick={onExample} />}
        </div>
      </div>
      <select
        aria-label="仓库版本"
        value={asset ? assets.indexOf(asset) : ''}
        onChange={(e) => {
          const chosen = assets[Number(e.target.value)];
          onChange({
            ...defaultPlacementSettings(chosen, null, s.road),
            weights: s.weights,
            searchBudget: s.searchBudget,
          });
        }}
      >
        <option disabled value="">
          请选择仓库及版本
        </option>
        {assets.map((a, i) => (
          <option key={a.assetId + '-' + a.version} value={i}>
            {a.name} · v{a.version}
          </option>
        ))}
      </select>
      <div className="pr-muted">
        {asset ? '尺寸 ' + asset.size.join(' × ') + ' 格' : '未选择资产'} · 母版保持不变
      </div>
      <div className="pr-scope">
        {scopeLabel}
        {scope && (
          <div>
            {coordinates(scope.min)} 至 {coordinates(scope.max)}
          </div>
        )}
      </div>
      <div className="pr-heading">
        <strong>入口 · 局部地板格</strong>
        {s.entrance ? (
          <ToolButton
            compact
            label="清除入口"
            icon={X}
            onClick={() => onChange({ ...s, entrance: null })}
          />
        ) : (
          <ToolButton
            label="标注入口"
            disabled={!asset}
            icon={Plus}
            onClick={() =>
              asset &&
              onChange({ ...s, entrance: [Math.floor(asset.size[0] / 2), 0, 0], out: [0, -1] })
            }
          />
        )}
      </div>
      {s.entrance && (
        <>
          <Vector
            name="入口"
            at={s.entrance}
            onChange={(entrance) => onChange({ ...s, entrance })}
          />
          <label className="pr-setting">
            入口朝向
            <select
              aria-label="入口朝向"
              value={s.out.join(',')}
              onChange={(e) => {
                const direction = directions.find((d) => d.out.join(',') === e.target.value);
                if (direction) onChange({ ...s, out: direction.out });
              }}
            >
              {directions.map((d) => (
                <option key={d.name} value={d.out.join(',')}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      <div className="pr-muted">相对仓库最小角，入口地板 Y=0，向上留空两格。</div>
      <div className="pr-heading">
        <strong>接路 · 世界路面格</strong>
        {s.road ? (
          <ToolButton
            compact
            label="清除道路锚点"
            icon={X}
            onClick={() => onChange({ ...s, road: null })}
          />
        ) : (
          <ToolButton
            label="指定道路"
            icon={Plus}
            disabled={!scope}
            onClick={() => scope && onChange({ ...s, road: props.suggestedRoad ?? [...scope.min] })}
          />
        )}
      </div>
      {s.road ? (
        <Vector name="道路" at={s.road} onChange={(road) => onChange({ ...s, road })} />
      ) : (
        <div className="pr-muted">
          {existingRoads ? '使用已提交道路，由会话核对接入点' : '未指定接入点'}
        </div>
      )}
      <label className="pr-setting">
        规划偏好
        <select
          aria-label="规划偏好"
          value={preference}
          onChange={(e) => {
            const id = e.target.value;
            if (id === 'warehouse' || id === 'residence')
              onChange({ ...s, weights: SUITABILITY_PRESETS[id] });
          }}
        >
          <option value="warehouse">少挖填 · 3D + 2F</option>
          <option value="residence">近道路 · 8D + 2F</option>
          {preference === 'custom' && (
            <option value="custom">
              自定义 · {s.weights.distanceWeight}D + {s.weights.earthworkWeight}F
            </option>
          )}
        </select>
      </label>
      <label className="pr-setting">
        搜索预算
        <input
          type="number"
          min={1}
          max={65536}
          aria-label="搜索预算"
          value={Number.isFinite(s.searchBudget) ? s.searchBudget : ''}
          onChange={(e) => onChange({ ...s, searchBudget: e.target.valueAsNumber })}
        />
      </label>
    </fieldset>
  );
}

function Review({
  plan,
  asset,
  selected,
  onSelect,
}: {
  plan: PlacementReport;
  asset: PlacementAsset;
  selected?: PlacementOption;
  onSelect: (id: string) => void;
}) {
  const end = selected?.path.at(-1);
  return (
    <>
      <div className="pr-heading">
        <strong>可行方案 · {plan.alternatives.length}</strong>
        <span className="pr-muted">已检查 {plan.checkedNodes} 个节点</span>
      </div>
      {plan.message && <div role="status">{plan.message}</div>}
      {!selected && !plan.message && (
        <div role="status">未返回可行方案，未写入场景。请检查受阻位置、入口或搜索预算。</div>
      )}
      <div className="pr-list" role="group" aria-label="放置候选方案">
        {plan.alternatives.map((c, i) => (
          <button
            key={c.id}
            type="button"
            className="pr-card"
            title={c.id}
            aria-label={'选择方案 ' + c.id}
            aria-pressed={c.id === selected?.id}
            onClick={() => onSelect(c.id)}
          >
            <strong>
              {i === 0 ? '推荐' : '备选 ' + i} · {c.rotation}°{c.mirrored ? ' 镜像' : ''}
            </strong>
            <span>
              代价 {c.score} · 铺路 {c.pave} 格
            </span>
            <span>
              挖 {c.cut} · 填 {c.fill}
            </span>
          </button>
        ))}
      </div>
      {selected && (
        <>
          <RouteDiagram choice={selected} asset={asset} />
          <div className="pr-stats">
            <span>落点 {coordinates(selected.anchor)}</span>
            <span>
              读取 {selected.reads} · 拟写入 {selected.writes} 格
            </span>
            <span>入口 {selected.entrances.map(coordinates).join('、')}</span>
            <span>接入 {end ? coordinates(end) : '未提供'}</span>
          </div>
          {selected.reason && <div>{selected.reason}</div>}
          <details>
            <summary>入口外侧至道路 · {selected.path.length} 个路径点</summary>
            <div className="pr-coords">{selected.path.map(coordinates).join(' → ')}</div>
          </details>
        </>
      )}
      {plan.rejected.length > 0 && (
        <div className="pr-rejections">
          <strong>受阻与排除 · {plan.rejected.length}</strong>
          {plan.rejected.map((r, i) => (
            <div key={i} className="pr-failure">
              <div>
                {r.id} {r.at && coordinates(r.at)} · 已检查 {r.checkedNodes} 个节点
              </div>
              <div>
                {solutions[r.code] ?? r.code}
                {r.message && ' ' + r.message}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export function PlacementReviewWorkbench(props: PlacementReviewWorkbenchProps) {
  const { assets, settings, plan, busy, error, onPreview, onPlan, onClear } = props;
  const [selection, setSelection] = useState<{ report: PlacementReport; id: string } | null>(null);
  const asset = assets.find(
    (a) => a.assetId === settings.assetId && a.version === settings.version,
  );
  const problem = issue(props, asset);
  const selected =
    plan?.alternatives.find((c) => selection?.report === plan && selection.id === c.id) ??
    plan?.alternatives[0];
  const ready = !!selected && !busy && !problem && !error;
  return (
    <div className="pr-panel" aria-busy={busy}>
      <div className="pr-body">
        <Settings props={props} asset={asset} />
        <section className="pr-report" aria-label="选址结果">
          {busy ? (
            <div role="status" className="pr-empty">
              正在处理，请稍候…
            </div>
          ) : plan && asset && !problem ? (
            <Review
              plan={plan}
              asset={asset}
              selected={selected}
              onSelect={(id) => setSelection({ report: plan, id })}
            />
          ) : (
            <div className="pr-empty">
              <Warehouse aria-hidden="true" />
              <strong>比较仓库落点与接路方案</strong>
              <span>选定资产、入口与接入点后计算。计算不会写入场景。</span>
            </div>
          )}
        </section>
      </div>
      {(error || problem) && (
        <div className="pr-alert" role="alert">
          {error || problem}
        </div>
      )}
      <div className="pr-footer pr-row">
        <ToolButton
          icon={X}
          label="清空方案"
          onClick={onClear}
          disabled={busy || (!plan && !error)}
        />
        <span className="pr-muted">预览后再确认写入</span>
        <ToolButton icon={Search} label="计算方案" onClick={onPlan} disabled={busy || !!problem} />
        <ToolButton
          icon={ScanEye}
          label="预览方案"
          onClick={() => {
            if (ready && selected) onPreview(selected.id);
          }}
          disabled={!ready}
        />
      </div>
    </div>
  );
}
