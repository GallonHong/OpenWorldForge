import { useLayoutEffect, useState } from 'react';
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
import { streetAnchors } from '../../../../../packages/client/src/street-path';
import { nearest } from '../../../../../packages/client/src/terrain-handles';
import type { TerrainStrokeEvent } from '@owf/viewport';
import { StreetPresets } from './StreetPresets';
type Props = Pick<
  TerrainPanelProps,
  'capture' | 'data' | 'run' | 'box' | 'library' | 'focusGroups'
> & {
  disabled: boolean;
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
const start = (): StreetRequest => ({
  style: 'oldTown',
  path: [],
  width: 3,
  shops: [],
  locked: [],
});
export function StreetTools(props: Props) {
  const r = props.data?.edit;
  if (!r || !props.run) return <p className="terrain-hint">请在桌面工程中规划街道。</p>;
  const key = [
    r.worldProject?.source.sourceId ?? props.data?.source,
    r.pending ? 'preview' : 'committed',
    r.district?.street?.id,
  ].join('/');
  return <Controls key={key} {...props} />;
}
function Controls({ data, run, capture, disabled, box, library, focusGroups }: Props) {
  const edit = data!.edit!;
  const actual = edit.district?.street;
  const [draft, setDraft] = useState<StreetRequest>(() =>
    actual
      ? {
          id: actual.id,
          width: actual.width,
          lampSpacing: actual.lampSpacing,
          path: actual.anchors,
          style: actual.style,
          shops: actual.shops.map((s) => s.kind),
          locked: actual.shops.filter((s) => s.locked).map((s) => s.group),
        }
      : start(),
  );
  const [preset, setPreset] = useState<DistrictRequest['preset']>(
    edit.district?.preset ?? 'victorian_harbor',
  );
  const [move, setMove] = useState(false);
  const [vertex, setVertex] = useState(false);
  const [error, setError] = useState('');
  const old = actual && draft.id === actual.id ? actual : undefined;
  const java = !['bedrock', 'project_bedrock'].includes(data!.source);
  function proposal(path: StreetPoint[]): DistrictRequest {
    return {
      trigger: 'manual_ui',
      order: 'forward',
      budget: 8192,
      project: edit.revision,
      dependencies: edit.revision + 1,
      preset,
      street: { ...draft, path },
    };
  }
  useLayoutEffect(() => {
    if (!capture) return;
    const pathFor = (s: TerrainStrokeEvent): StreetPoint[] => {
      if (vertex) {
        const selected = nearest(draft.path, s.start);
        return draft.path.map((p, i) => (i === selected ? s.end : p));
      }
      if (!move) return streetAnchors(s.samples);
      const dx = Math.round(s.end[0] - s.start[0]),
        dz = Math.round(s.end[1] - s.start[1]);
      return draft.path.map(([x, z]) => [x + dx, z + dz]);
    };
    capture.current = (s) => {
      if (disabled) return true;
      setError('');
      const path = pathFor(s);
      if (path.length < 2 || path.length > 16)
        setError('需要 2 至 16 个锚点，请缩短路径或减少弯道。');
      else setDraft((prev) => ({ ...prev, path }));
      setMove(false);
      setVertex(false);
      return true;
    };
    Object.assign(capture.current, {
      openPath: true,
      handles: draft.path,
      brushRadius: draft.width / 2,
      streetIntent: (s: TerrainStrokeEvent) => {
        const path = pathFor(s);
        return disabled || path.length < 2 || path.length > 16 ? null : proposal(path);
      },
    });
    return () => {
      capture.current = null;
    };
  }, [capture, move, vertex, draft, edit.revision, preset, disabled]);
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
      path:
        a - x >= b - z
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
      <Foldout label={old ? '调整当前街道' : '新建街道'}>
        <p className="terrain-hint">
          {vertex
            ? '按住要修改的拐点拖到新位置。拖动显示预计改动，松手后可继续调整。'
            : move
              ? '拖动平移全线，待核对后再应用。'
              : '拖动绘制街道走向。按实际地表顺坡选路，避开建筑、保护区和水面。'}
        </p>
        <div className="terrain-btn-row">
          <button className="terrain-mini-btn" disabled={disabled || !box} onClick={useBox}>
            沿选区长边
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
                setDraft(start());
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
                  path: [
                    [x, min[2] + 3],
                    [x, max[2] - 3],
                  ],
                });
                setError('');
              }}
            >
              按窗口建立两点
            </button>
          )}
        </details>
        <Property label="选路">
          <select
            aria-label="选路方式"
            disabled={disabled}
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
          label={old ? '预览改线' : '预览街道'}
          disabled={disabled || !!error || draft.path.length < 2}
          onClick={preview}
        />
        {actual?.dryMarket && (
          <p className="terrain-hint" role="status">
            鱼市附近八格内未找到可靠水岸。保留沿街鱼摊，不建设水岸设施。
          </p>
        )}
        {actual && (
          <p className="terrain-hint">
            {actual.path.length} 格中心线 · {actual.shops.length} 栋建筑 · {actual.connectors}{' '}
            格接路 · 挖 {actual.cut ?? 0} 格 / 填 {actual.fill ?? 0} 格 · {actual.clearedTrees}{' '}
            棵自动树退让。随路商铺保留组内手改，锁定商铺留在原址。
          </p>
        )}
      </Foldout>
      {library && (
        <StreetPresets
          focusGroups={focusGroups}
          library={library}
          edit={edit}
          disabled={disabled}
          draft={draft}
          names={shops}
          load={(r, p) => {
            setDraft(r);
            setPreset(p);
            setMove(false);
            setError('');
          }}
        />
      )}
    </>
  );
}
