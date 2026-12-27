import { useLayoutEffect, useState } from 'react';
import { ToolActions } from '../../editor/ContextBar';
import { Eye, Plus, Trash2 } from 'lucide-react';
import { Foldout, ToolButton, Property } from '@owf/ui';
import type { TerrainPanelProps } from '../../TerrainPanel';
import type {
  StreetRequest,
  StreetStyle,
  StoreKind,
  StreetPoint,
  DistrictRequest,
} from '../../../../../packages/client/src/district';
import { streetAnchors, bridgeAnchors } from '../../../../../packages/client/src/street-path';
import { nearest } from '../../../../../packages/client/src/terrain-handles';
import type { TerrainStrokeEvent } from '@owf/viewport';
import { StreetPresets } from './StreetPresets';
import { outlineOf } from '../../TerrainPanelAreas';
import { StreetNodes } from './StreetNodes';
import { DoorButton } from './JointNote';
type Props = Pick<
  TerrainPanelProps,
  'capture' | 'data' | 'run' | 'box' | 'library' | 'focusGroups'
> & {
  disabled: boolean;
  zoned?: boolean;
};
const styles: Record<StreetStyle, string> = {
  oldTown: '老街',
  grid: '街坊网格',
  hillside: '顺坡',
  waterfront: '沿岸',
};
const shops: Record<StoreKind, string> = {
  tavern: '炉火酒馆',
  bakery: '麦香面包店',
  fishMarket: '潮汐鱼市',
  lookout: '望山亭',
};
const start = (zoned: boolean, java: boolean): StreetRequest => ({
  style: zoned ? 'grid' : 'oldTown',
  path: [],
  width: 3,
  shops: zoned && java ? ['tavern', 'bakery'] : [],
  locked: [],
});
export function StreetTools(props: Props) {
  const r = props.data?.edit;
  if (!r || !props.run) return <p className="terrain-hint">请在桌面工程中规划街道。</p>;
  const key = [
    r.worldProject?.source.sourceId ?? props.data?.source,
    r.pending ? 'preview' : 'committed',
    props.zoned ? 'zone' : 'path',
    r.revision,
    r.district?.street?.id,
  ].join('/');
  return <Controls key={key} {...props} />;
}
function Controls({
  data,
  run,
  capture,
  disabled,
  box,
  library,
  focusGroups,
  zoned = false,
}: Props) {
  const edit = data!.edit!;
  const java = !['bedrock', 'project_bedrock'].includes(data!.source);
  const actual = !!edit.district?.street?.zone === zoned ? edit.district?.street : undefined;
  const [layout, setLayout] = useState<'block' | 'market'>(actual?.zone?.layout ?? 'block');
  const valid = (path: StreetPoint[]) =>
    zoned ? path.length >= 3 && path.length <= 256 : path.length >= 2 && path.length <= 16;
  const [draft, setDraft] = useState<StreetRequest>(() =>
    actual
      ? {
          id: actual.id,
          bridge: !!actual.span,
          entrances: actual.entrances,
          width: actual.width,
          lampSpacing: actual.lampSpacing,
          path: actual.zone?.outline ?? actual.anchors,
          preserveTrees: actual.preserveTrees,
          style: actual.style,
          shops: actual.shops.map((s) => s.kind),
          locked: actual.shops.filter((s) => s.locked).map((s) => s.group),
        }
      : start(zoned, java),
  );
  const [preset, setPreset] = useState<DistrictRequest['preset']>(
    edit.district?.preset ?? 'victorian_harbor',
  );
  const [move, setMove] = useState(false);
  const [vertex, setVertex] = useState(false);
  const [error, setError] = useState('');
  const old = actual && draft.id === actual.id ? actual : undefined;
  function proposal(path: StreetPoint[]): DistrictRequest {
    return {
      trigger: 'manual_ui',
      order: 'forward',
      budget: 8192,
      project: edit.revision,
      dependencies: edit.revision + 1,
      preset,
      street: {
        ...draft,
        path: zoned ? [] : path,
        zone: zoned ? { layout, outline: path } : undefined,
      },
    };
  }
  useLayoutEffect(() => {
    if (!capture) return;
    const pathFor = (s: TerrainStrokeEvent): StreetPoint[] => {
      if (vertex) {
        const selected = nearest(draft.path, s.start);
        if (draft.bridge && draft.path.length === 2) {
          const line = bridgeAnchors(draft.path[1 - selected]!, s.end);
          return selected === 0 ? line.reverse() : line;
        }
        return draft.path.map((p, i) => (i === selected ? s.end : p));
      }
      if (!move)
        return zoned
          ? outlineOf(s.samples)
          : draft.bridge
            ? bridgeAnchors(s.start, s.end)
            : streetAnchors(s.samples);
      const dx = Math.round(s.end[0] - s.start[0]),
        dz = Math.round(s.end[1] - s.start[1]);
      return draft.path.map(([x, z]) => [x + dx, z + dz]);
    };
    capture.current = (s) => {
      if (disabled) return true;
      setError('');
      const path = pathFor(s);
      if (!valid(path))
        setError(
          zoned
            ? '请画一个包含 3 至 256 个拐点的简单轮廓。'
            : '需要 2 至 16 个锚点，请缩短路径或减少弯道。',
        );
      else setDraft((prev) => ({ ...prev, path }));
      setMove(false);
      setVertex(false);
      return true;
    };
    Object.assign(capture.current, {
      openPath: true,
      handles: zoned && valid(draft.path) ? [...draft.path, draft.path[0]!] : draft.path,
      brushRadius: draft.width / 2,
      streetIntent: (s: TerrainStrokeEvent) => {
        const path = pathFor(s);
        return disabled || !valid(path) ? null : proposal(path);
      },
    });
    return () => {
      capture.current = null;
    };
  }, [capture, move, vertex, draft, edit.revision, preset, disabled, zoned, layout]);
  function preview() {
    if (!run || disabled) return;
    run({ action: 'district', op: proposal(draft.path) });
  }
  function useBox() {
    if (!box) return;
    const [x, , z] = box.min,
      [a, , b] = box.max;
    const midX = Math.floor((x + a) / 2),
      midZ = Math.floor((z + b) / 2);
    setDraft({
      ...draft,
      path: zoned
        ? [
            [x, z],
            [a + 1, z],
            [a + 1, b + 1],
            [x, b + 1],
          ]
        : a - x >= b - z
          ? [
              [x, midZ],
              [a, midZ],
            ]
          : [
              [midX, z],
              [midX, b],
            ],
    });
    setError('');
  }
  return (
    <>
      <ToolActions>
        <label>
          改宽度
          <select
            aria-label="任务栏路宽"
            disabled={disabled}
            value={draft.width}
            onChange={(e) => setDraft({ ...draft, width: +e.target.value as 1 | 3 | 5 })}
          >
            {[1, 3, 5].map((n) => (
              <option key={n} value={n}>
                {n} 格
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={disabled || draft.path.length < 2}
          title="在主视口拖动已有拐点"
          aria-pressed={vertex}
          onClick={() => {
            setMove(false);
            setVertex(!vertex);
          }}
        >
          改路线
        </button>
        <label data-secondary>
          换预设
          <select
            aria-label="任务栏选路预设"
            disabled={disabled || draft.bridge || (zoned && layout === 'market')}
            value={draft.style}
            onChange={(e) => setDraft({ ...draft, style: e.target.value as StreetStyle })}
          >
            {Object.entries(styles).map(([key, label]) => (
              <option value={key} key={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          data-primary
          disabled={disabled || !!error || !valid(draft.path)}
          onClick={preview}
        >
          预览变化
        </button>
      </ToolActions>
      <Foldout label={zoned ? '街区范围' : old ? '调整当前街道' : '新建街道'}>
        {zoned && (
          <>
            <div className="terrain-btn-row">
              {(['block', 'market'] as const).map((k) => (
                <button
                  key={k}
                  className="terrain-tool-chip"
                  disabled={disabled}
                  aria-pressed={layout === k}
                  onClick={() => {
                    setLayout(k);
                    setDraft((prev) => ({
                      ...prev,
                      style: k === 'market' ? 'waterfront' : 'grid',
                      shops:
                        prev.id || prev.templates || !java
                          ? prev.shops
                          : k === 'market'
                            ? ['fishMarket', 'tavern']
                            : ['tavern', 'bakery'],
                    }));
                  }}
                >
                  {k === 'block' ? '围合街区' : '沿岸市场'}
                </button>
              ))}
            </div>
            {edit.terrain?.areas?.map(
              (a) =>
                a.outline.length >= 3 && (
                  <button
                    className="terrain-mini-btn"
                    key={a.id}
                    disabled={disabled}
                    onClick={() => {
                      setDraft({ ...draft, path: a.outline });
                      setError('');
                    }}
                  >
                    沿用 {a.name} 轮廓
                  </button>
                ),
            )}
          </>
        )}
        <p className="terrain-hint">
          {vertex
            ? '按住要修改的拐点拖到新位置。拖动显示预计改动，松手后可继续调整。'
            : move
              ? '拖动平移全线，待核对后再应用。'
              : zoned
                ? '在地面拖动圈出范围，自动闭合。仅在轮廓内选路和落铺。'
                : '拖动绘制街道走向。按实际地表顺坡选路，避开建筑、保护区和水面。'}
        </p>
        <div className="terrain-btn-row">
          <button className="terrain-mini-btn" disabled={disabled || !box} onClick={useBox}>
            {zoned ? '沿用选区范围' : '沿选区长边'}
          </button>
          <button
            className="terrain-tool-chip"
            aria-pressed={move}
            disabled={disabled || draft.path.length < 2}
            onClick={() => {
              setVertex(false);
              setMove(!move);
            }}
          >
            平移街道
          </button>
          <button
            className="terrain-tool-chip"
            disabled={disabled || draft.path.length < 2}
            aria-pressed={vertex}
            onClick={() => {
              setMove(false);
              setVertex(!vertex);
            }}
          >
            拖动拐点
          </button>
          {old && (
            <button
              className="terrain-mini-btn"
              disabled={disabled}
              onClick={() => {
                setDraft(start(zoned, java));
                setLayout('block');
                setVertex(false);
                setMove(false);
                setError('');
              }}
            >
              另画一条
            </button>
          )}
        </div>
        {error && (
          <p className="terrain-error" role="alert">
            {error}
          </p>
        )}
        {draft.path.length >= 2 && (
          <p role="status" className="terrain-hint">
            起点 {draft.path[0]!.join(' / ')} → 终点 {draft.path.at(-1)!.join(' / ')} ·{' '}
            {draft.path.length} 锚点
          </p>
        )}
        <details>
          <summary className="terrain-hint">精调路径坐标</summary>
          {draft.path.map(([x, z], i) => (
            <Property
              key={i}
              label={i === 0 ? '起点' : i === draft.path.length - 1 ? '终点' : '转折 ' + i}
            >
              {([0, 1] as const).map((axis) => (
                <input
                  key={axis}
                  className="terrain-input"
                  type="number"
                  disabled={disabled}
                  aria-label={'锚点 ' + (i + 1) + (axis === 0 ? ' X' : ' Z')}
                  value={axis === 0 ? x : z}
                  onChange={(event) => {
                    const path = draft.path.map((p) => [...p] as StreetPoint);
                    path[i]![axis] = Math.trunc(+event.target.value);
                    setDraft({ ...draft, path });
                    setError('');
                  }}
                />
              ))}
            </Property>
          ))}
          {draft.path.length === 0 && (
            <button
              className="terrain-mini-btn"
              disabled={disabled}
              onClick={() => {
                const min = data!.min,
                  max = data!.max;
                const x = Math.floor((min[0] + max[0]) / 2);
                setDraft({
                  ...draft,
                  path: zoned
                    ? [
                        [min[0] + 2, min[2] + 2],
                        [max[0] - 1, min[2] + 2],
                        [max[0] - 1, max[2] - 1],
                        [min[0] + 2, max[2] - 1],
                      ]
                    : [
                        [x, min[2] + 3],
                        [x, max[2] - 3],
                      ],
                });
                setError('');
              }}
            >
              {zoned ? '按窗口圈地' : '按窗口建立两点'}
            </button>
          )}
        </details>
        {!zoned && (
          <>
            <label className="terrain-hint">
              <input
                type="checkbox"
                checked={!!draft.bridge}
                disabled={disabled}
                onChange={(event) => {
                  setDraft({ ...draft, bridge: event.target.checked });
                  setMove(false);
                  setVertex(false);
                  setError('');
                }}
              />
              过河桥
            </label>
            {draft.bridge && (
              <p className="terrain-hint">
                沿 X 或 Z 轴拖过连续河面。两端各留至少八格干地作为引道，松手后可精调两端坐标。
              </p>
            )}
            {actual?.span && (
              <p className="terrain-hint">
                桥面 Y {actual.span.deck} · 水面 Y {actual.span.water} · 桥下{' '}
                {actual.span.clearance} 格净空 · 保留 {actual.span.wetCells} 列水体
              </p>
            )}
          </>
        )}
        <Property label="选路">
          <select
            aria-label="选路方式"
            disabled={disabled || draft.bridge || (zoned && layout === 'market')}
            className="terrain-input"
            value={draft.style}
            onChange={(e) => setDraft({ ...draft, style: e.target.value as StreetStyle })}
          >
            {Object.entries(styles).map(([key, label]) => (
              <option value={key} key={key}>
                {label}
              </option>
            ))}
          </select>
        </Property>
        <Property label="路宽">
          <select
            aria-label="街道路宽"
            disabled={disabled}
            className="terrain-input"
            value={draft.width}
            onChange={(e) => setDraft({ ...draft, width: +e.target.value as 1 | 3 | 5 })}
          >
            {[1, 3, 5].map((n) => (
              <option key={n} value={n}>
                {n} 格
              </option>
            ))}
          </select>
        </Property>
        <Property label="灯距">
          <select
            className="terrain-input"
            aria-label="街道地灯间距"
            disabled={disabled}
            value={draft.lampSpacing ?? 0}
            onChange={(e) => setDraft({ ...draft, lampSpacing: +e.target.value })}
          >
            <option value={0}>不设地灯</option>
            {[4, 6, 8, 12, 16, 24, 32].map((n) => (
              <option key={n} value={n}>
                每 {n} 格
              </option>
            ))}
          </select>
        </Property>
        <Property label="铺装">
          <select
            aria-label="街道铺装"
            disabled={disabled}
            className="terrain-input"
            value={preset}
            onChange={(e) => setPreset(e.target.value as DistrictRequest['preset'])}
          >
            <option value="victorian_harbor">石砖</option>
            <option value="modern">{java ? '灰色混凝土' : '平滑石'}</option>
          </select>
        </Property>
        {java && !old && (
          <div className="terrain-btn-row">
            {(Object.keys(shops) as StoreKind[]).map((k) => (
              <ToolButton
                key={k}
                icon={Plus}
                label={shops[k]}
                disabled={disabled || draft.shops.length >= 4}
                onClick={() =>
                  setDraft({
                    ...draft,
                    shops: [...draft.shops, k],
                    templates: draft.templates ? [...draft.templates, null] : undefined,
                  })
                }
              />
            ))}
          </div>
        )}
        {java && draft.shops.length > 0 && (
          <label className="terrain-hint">
            <input
              type="checkbox"
              checked={!!draft.entrances}
              disabled={disabled}
              onChange={(e) => setDraft({ ...draft, entrances: e.target.checked })}
            />
            预览门前踏步
          </label>
        )}
        <ul className="terrain-list">
          {draft.shops.map((k, i) => {
            const shop = old?.shops[i];
            return (
              <li key={i} className="terrain-item">
                <div className="terrain-item-meta">
                  {shops[k]}{' '}
                  {shop && (
                    <span>
                      组 {shop.group}
                      {shop.edited ? ' · 已手改' : ''}
                    </span>
                  )}
                </div>
                {shop ? (
                  <>
                    <p className="terrain-hint">
                      {shop.previous && shop.previous.join() !== shop.door.join()
                        ? shop.previous.join(' / ') + ' → '
                        : ''}
                      {shop.door.join(' / ')}
                      <DoorButton at={shop.door} group={shop.group} />
                    </p>
                    <label className="terrain-hint">
                      <input
                        type="checkbox"
                        checked={draft.locked.includes(shop.group)}
                        disabled={disabled}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            locked: e.target.checked
                              ? [...draft.locked, shop.group]
                              : draft.locked.filter((g) => g !== shop.group),
                          })
                        }
                      />
                      改线时锁定位置
                    </label>
                  </>
                ) : (
                  <ToolButton
                    icon={Trash2}
                    label="移除商铺"
                    disabled={disabled}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        shops: draft.shops.filter((_, index) => i !== index),
                        templates: draft.templates?.filter((_, index) => i !== index),
                      })
                    }
                  />
                )}
              </li>
            );
          })}
        </ul>
        <ToolButton
          icon={Eye}
          label={zoned ? '预览街区' : old ? '预览改线' : '预览街道'}
          disabled={disabled || !!error || !valid(draft.path)}
          onClick={preview}
        />
        {actual?.dryMarket && (
          <p className="terrain-hint" role="status">
            鱼市附近八格内未找到可靠水岸。保留沿街鱼摊，不建设水岸设施。
          </p>
        )}
        {actual?.access?.map((a) => (
          <p key={a.group} className="terrain-hint">
            组 {a.group} · {a.note} · {a.at.join(' / ')}
          </p>
        ))}
        {old && (
          <button
            className="terrain-mini-btn"
            disabled={disabled || !!error || !valid(draft.path)}
            title="允许根据已改变的地形重新选路和调整未锁定的商铺，先核对再应用"
            onClick={() => {
              const op = proposal(draft.path);
              op.street!.refit = true;
              run?.({ action: 'district', op });
            }}
          >
            按当前地形重算
          </button>
        )}
        {actual && (
          <p className="terrain-hint">
            {actual.path.length} 格中心线 · {actual.shops.length} 栋建筑 · {actual.connectors}{' '}
            格接路 · 挖 {actual.cut ?? 0} 格 / 填 {actual.fill ?? 0} 格 · {actual.clearedTrees}{' '}
            棵自动树退让。随路商铺保留组内手改，锁定商铺留在原址。
          </p>
        )}
      </Foldout>
      {actual?.zone && (
        <p className="terrain-hint">
          {actual.zone.layout === 'market' ? '沿岸市场' : '围合街区'} · {actual.enclosed ?? 0}{' '}
          个围合地块
        </p>
      )}
      <StreetNodes {...{ actual, draft, setDraft, disabled, preset, setPreset, focusGroups }} />
      {library && (
        <StreetPresets
          zoned={zoned}
          focusGroups={focusGroups}
          library={library}
          edit={edit}
          disabled={disabled}
          draft={draft}
          names={shops}
          load={(r, p) => {
            if (zoned && r.zone) setLayout(r.zone.layout);
            setDraft(
              zoned && (r.zone?.layout ?? layout) === 'market' ? { ...r, style: 'waterfront' } : r,
            );
            setPreset(p);
            setVertex(false);
            setMove(false);
            setError('');
          }}
        />
      )}
    </>
  );
}
