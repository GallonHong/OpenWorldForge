import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { ToolActions, ToolBarHost } from './editor/ContextBar';
import { nearest } from '../../../packages/client/src/terrain-handles';
import { TreePicker } from './world-planning/terrain-tools/TreePicker';
import { AreaCoordinates } from './world-planning/terrain-tools/AreaCoordinates';
import type { TreeAsset, AssetLibraryStore } from '@owf/client';
import { Eye, Plus, Trash2, Trees } from 'lucide-react';
import { Foldout, Property, ToolButton } from '@owf/ui';
import type { TerrainStrokeEvent } from '@owf/viewport';
import type {
  TerrainAction,
  TerrainArea,
  TerrainDocument,
  AreaRecipe,
  VoxelPreview,
} from '@owf/client';

type Point = [number, number];
type XYZ = [number, number, number];
export interface AreaPanelInput {
  data?: VoxelPreview;
  capture?: { current: ((stroke: TerrainStrokeEvent) => boolean) | null };
  hit?: XYZ;
  box?: { min: XYZ; max: XYZ };
  initialPage?: 'sculpt' | 'ecology' | 'procedural';
}

const titles: Record<AreaRecipe['kind'], string> = {
  forest: '林区',
  mountain: '山脉',
  lake: '湖泊',
  wooded: '山地林带',
  reserve: '生态留白',
};
const limits = {
  height: [1, 80],
  density: [0, 100],
  understory: [0, 100],
  reeds: [0, 100],
  depth: [1, 32],
  level: [-4096, 4096],
  feather: [0, 24],
  seed: [0, 2147483647],
} as const;
type Params = Record<keyof typeof limits, number>;
function recipe(kind: AreaRecipe['kind'], p: Params): AreaRecipe {
  const { height, density, depth, level } = p;
  switch (kind) {
    case 'wooded':
      return { kind, height, density };
    case 'lake':
      return { kind, depth, level };
    case 'mountain':
      return { kind, height };
    case 'forest':
      return { kind, density };
    case 'reserve':
      return { kind };
  }
}
export function outlineOf(points: Point[]) {
  const out: Point[] = [];
  for (const p of points) {
    const at: Point = [Math.round(p[0]), Math.round(p[1])];
    const b = out.at(-1),
      a = out.at(-2);
    if (b && b[0] === at[0] && b[1] === at[1]) continue;
    if (
      a &&
      b &&
      (b[0] - a[0]) * (at[1] - b[1]) === (b[1] - a[1]) * (at[0] - b[0]) &&
      (b[0] - a[0]) * (at[0] - b[0]) + (b[1] - a[1]) * (at[1] - b[1]) > 0
    )
      out.pop();
    out.push(at);
  }
  if (out.length > 1 && out[0]![0] === out.at(-1)![0] && out[0]![1] === out.at(-1)![1]) out.pop();
  return out;
}
type Props = AreaPanelInput & {
  library?: AssetLibraryStore;
  doc: TerrainDocument;
  onAction: (a: TerrainAction) => void;
  disabled: boolean;
};
export function TerrainPanelAreas(props: Props) {
  const key = [props.initialPage, props.data?.edit?.worldProject?.source.sourceId].join('/');
  return <AreaControls key={key} {...props} />;
}
function AreaControls({
  capture,
  box,
  data,
  hit,
  doc,
  onAction,
  initialPage,
  disabled,
  library,
}: Props) {
  const procedural = initialPage === 'procedural';
  const [kind, setKind] = useState<AreaRecipe['kind']>(procedural ? 'wooded' : 'forest');
  const [params, setParams] = useState<Params>({
    height: 5,
    density: 70,
    understory: 0,
    reeds: 0,
    depth: 3,
    level: hit?.[1] ?? data?.min[1] ?? 63,
    seed: 1898,
    feather: 2,
  });
  const [name, setName] = useState('');
  const [id, setId] = useState<number>();
  const [ring, setRing] = useState<Point[]>([]);
  const [tree, setTree] = useState<TreeAsset>();
  const treePanel = useRef<HTMLDivElement>(null);
  const { reveal } = useContext(ToolBarHost);
  const [mode, setMode] = useState<'outline' | 'paint' | 'erase'>('outline');
  const [radius, setRadius] = useState(4);
  const [offset, setOffset] = useState<Point>([0, 0]);
  const [created, setCreated] = useState<number>();
  const [point, setPoint] = useState<Point>();
  const [moving, setMoving] = useState(false);
  const [handle, setHandle] = useState<'vertex' | 'height' | 'foot'>();
  const areas = doc.areas ?? [],
    pins = doc.pins ?? [];
  const active = areas.find((a) => a.id === id);
  const painted =
    kind === 'forest'
      ? active?.painted?.map(
          ([x, z, on]) => [x + offset[0], z + offset[1], on] as [number, number, number],
        )
      : undefined;
  useLayoutEffect(() => {
    if (created !== undefined && areas.some((a) => a.id === created)) {
      setId(created);
      setCreated(undefined);
    }
  }, [created, areas]);
  function choose(a?: TerrainArea) {
    setHandle(undefined);
    setTree(a?.tree);
    setCreated(undefined);
    setOffset([0, 0]);
    setMode('outline');
    setMoving(false);
    setId(a?.id);
    setName(a?.name ?? '');
    setRing(a?.outline ?? []);
    setPoint(undefined);
    if (a) {
      setKind(a.recipe.kind);
      setParams((p) => ({
        ...p,
        ...a.recipe,
        feather: a.feather,
        seed: a.seed,
        understory: a.understory ?? 0,
        reeds: a.reeds ?? 0,
      }));
    }
  }
  useLayoutEffect(() => {
    if (!capture) return;
    const brushing = kind === 'forest' && mode !== 'outline' && !moving && !handle;
    const change = (s: TerrainStrokeEvent) => {
      const dx = Math.round(s.end[0] - s.start[0]),
        dz = Math.round(s.end[1] - s.start[1]);
      const i = nearest(ring, s.start);
      const outline = ring.map(([x, z], n): Point =>
        moving ? [x + dx, z + dz] : handle === 'vertex' && n === i ? s.end : [x, z],
      );
      const p = { ...params };
      if (handle === 'height')
        p.height = Math.max(1, Math.min(80, params.height + Math.round((s.dragY ?? 0) / 8)));
      if (handle === 'foot') {
        const [x, z] = ring[i] ?? s.start;
        p.feather = Math.min(24, Math.round(Math.hypot(x - s.end[0], z - s.end[1])));
      }
      return { outline, p, dx, dz };
    };
    const reshape = (s: TerrainStrokeEvent): TerrainAction => {
      const { outline, p, dx, dz } = change(s);
      return {
        op: 'putArea',
        area: {
          id,
          outline,
          tree: kind === 'forest' || kind === 'wooded' ? tree : undefined,
          painted: moving ? painted?.map(([x, z, on]) => [x + dx, z + dz, on]) : painted,
          name: name.trim() || titles[kind],
          recipe: recipe(kind, p),
          reeds: kind === 'lake' ? p.reeds : 0,
          understory: kind === 'wooded' || kind === 'forest' ? p.understory : 0,
          seed: p.seed,
          feather: p.feather,
        },
      };
    };
    const intent = (stroke: TerrainStrokeEvent): TerrainAction => ({
      op: 'forestBrush',
      radius,
      erase: mode === 'erase',
      samples: stroke.samples,
      area: {
        id,
        name: name.trim() || '手刷林区',
        tree,
        painted,
        outline: ring,
        seed: params.seed,
        feather: params.feather,
        recipe: { kind: 'forest', density: params.density },
        understory: params.understory,
      },
    });
    capture.current = (stroke) => {
      if (!disabled) {
        if (brushing) {
          if (!id) setCreated(doc.nextId);
          onAction(intent(stroke));
          return true;
        }
        const points = outlineOf(stroke.samples);
        if (moving || handle) {
          const { outline, p, dx, dz } = change(stroke);
          setRing(outline);
          setParams(p);
          if (moving) setOffset(([x, z]) => [x + dx, z + dz]);
          setMoving(false);
          setHandle(undefined);
        } else if (points.length === 1) setPoint(points[0]);
        else {
          if (!id && ring.length === 0 && kind === 'lake')
            setParams((p) => ({ ...p, level: stroke.hitY }));
          setRing(points);
          setPoint(undefined);
        }
      }
      return true;
    };
    Object.assign(capture.current, {
      openPath: brushing || moving || !!handle,
      handles: handle || moving ? ring : undefined,
      terrainIntent: brushing ? intent : moving || handle ? reshape : undefined,
      brushRadius: brushing ? radius : moving || handle ? 0.5 : undefined,
    });
    return () => {
      capture.current = null;
    };
  }, [
    capture,
    disabled,
    moving,
    handle,
    id,
    ring,
    kind,
    mode,
    painted,
    radius,
    onAction,
    doc.nextId,
    params,
    name,
    tree,
  ]);
  function numberField(k: keyof Params, label: string) {
    const [min, max] = limits[k];
    return (
      <Property label={label}>
        <input
          type="number"
          aria-label={label}
          value={params[k]}
          className="terrain-input"
          min={min}
          max={max}
          onChange={(e) =>
            setParams({ ...params, [k]: Math.max(min, Math.min(max, Math.trunc(+e.target.value))) })
          }
        />
      </Property>
    );
  }
  if (!data?.edit)
    return <p className="terrain-hint">在桌面打开世界或蓝图后，可在原地圈选并预览。</p>;
  const coords = point ?? (hit ? ([hit[0], hit[2]] as Point) : undefined);
  const usable =
    (ring.length >= 3 && ring.length <= 256) || (ring.length === 0 && !!painted?.length);
  const disabledDraft = disabled || (id !== undefined && !active);
  const trees = kind === 'forest' || kind === 'wooded';
  const canSelectTree = library && trees && !['bedrock', 'project_bedrock'].includes(data.source);
  const previewArea = () =>
    onAction({
      op: 'putArea',
      area: {
        id,
        tree: kind === 'forest' || kind === 'wooded' ? tree : undefined,
        painted,
        name: name.trim() || titles[kind],
        recipe: recipe(kind, params),
        reeds: kind === 'lake' ? params.reeds : 0,
        understory: kind === 'forest' || kind === 'wooded' ? params.understory : 0,
        outline: ring,
        seed: params.seed,
        feather: params.feather,
      },
    });
  function showTrees() {
    reveal();
    requestAnimationFrame(() => {
      const picker = treePanel.current?.querySelector('details');
      if (!picker) return;
      picker.ownerDocument.defaultView?.focus();
      picker
        .closest('.ui-foldout')
        ?.querySelector<HTMLButtonElement>(':scope > button[aria-expanded="false"]')
        ?.click();
      for (let node: HTMLElement | null = picker; node; node = node.parentElement) {
        if (node.tagName === 'DETAILS') (node as HTMLDetailsElement).open = true;
      }
      requestAnimationFrame(() => {
        picker.scrollIntoView({ block: 'center' });
        picker.querySelector('input')?.focus();
      });
    });
  }
  return (
    <>
      {trees && (
        <ToolActions>
          <label>
            调密度
            <input
              aria-label="任务栏林区密度"
              type="range"
              min="0"
              max="100"
              value={params.density}
              disabled={disabledDraft}
              onChange={(e) => setParams({ ...params, density: e.target.valueAsNumber })}
            />
            {params.density}%
          </label>
          {canSelectTree && (
            <button type="button" data-secondary disabled={disabledDraft} onClick={showTrees}>
              换树种
            </button>
          )}
          <button
            type="button"
            data-primary
            disabled={!usable || disabledDraft}
            onClick={previewArea}
            title="按当前范围和种子重新生成预览，核对后再应用"
          >
            重新生成
          </button>
        </ToolActions>
      )}
      <Foldout label={procedural ? '当前地形 · 生成预设' : '当前地形 · 生态圈选'}>
        {kind === 'forest' && (
          <>
            <div className="terrain-btn-row">
              {(['outline', 'paint', 'erase'] as const).map((k) => (
                <button
                  key={k}
                  className="terrain-tool-chip"
                  aria-pressed={mode === k}
                  disabled={disabled || (k === 'erase' && !active)}
                  onClick={() => setMode(k)}
                >
                  {k === 'outline' ? '圈地' : k === 'paint' ? '刷林区' : '擦出空地'}
                </button>
              ))}
            </div>
            {mode !== 'outline' && (
              <Property label="林刷半径">
                <input
                  type="range"
                  aria-label="林刷半径"
                  min={1}
                  max={16}
                  value={radius}
                  onChange={(e) => setRadius(+e.target.value)}
                />
                <span className="terrain-num">{radius}</span>
              </Property>
            )}
          </>
        )}
        {library && canSelectTree && (
          <div ref={treePanel}>
            <TreePicker library={library} disabled={disabled} tree={tree} choose={setTree} />
          </div>
        )}
        <div className="terrain-btn-row">
          {(procedural
            ? (['wooded', 'mountain', 'lake', 'forest', 'reserve'] as const)
            : (['forest', 'reserve', 'wooded'] as const)
          ).map((k) => (
            <button
              key={k}
              type="button"
              className="terrain-tool-chip"
              disabled={disabled}
              aria-pressed={k === kind}
              onClick={() => {
                setKind(k);
                setHandle(undefined);
                setMoving(false);
              }}
            >
              {titles[k]}
            </button>
          ))}
        </div>
        <div className="terrain-hint">
          {handle
            ? handle === 'height'
              ? '向上拉动山峰，每 8 像素调整一格。'
              : handle === 'foot'
                ? '从一个边界拐点向内拖动，调整山脚的过渡宽度。'
                : '拖动最近的拐点改变轮廓，核对后再应用。'
            : kind === 'forest' && mode !== 'outline' && !moving
              ? '拖动刷林区或擦出留白。松手应用一笔，空地在改变密度后仍会保留。'
              : moving
                ? '拖动平移整个区域，松手后核对新位置。'
                : '拖动圈地，松手自动闭合。单击选取手种树位置。'}
          {kind === 'wooded'
            ? '山势与树位共用轮廓和种子。'
            : kind === 'reserve'
              ? '仅排除生成树，手种树保留。'
              : ''}
        </div>
        <div className="terrain-btn-row">
          <button
            className="terrain-mini-btn"
            disabled={disabled || !box}
            onClick={() => {
              if (box) {
                const [x, , z] = box.min,
                  [u, , v] = box.max;
                setRing([
                  [x, z],
                  [u + 1, z],
                  [u + 1, v + 1],
                  [x, v + 1],
                ]);
                setPoint(undefined);
              }
            }}
          >
            用已有选区
          </button>
          <button className="terrain-mini-btn" disabled={disabled} onClick={() => choose()}>
            新建圈地
          </button>
          <button
            className="terrain-tool-chip"
            disabled={disabled || !usable}
            aria-pressed={moving}
            onClick={() => {
              setHandle(undefined);
              setMoving(!moving);
            }}
          >
            拖动平移
          </button>
          {usable &&
            ring.length >= 3 &&
            (['vertex', 'height', 'foot'] as const).map((k) =>
              k === 'vertex' || kind === 'mountain' || kind === 'wooded' ? (
                <button
                  key={k}
                  className="terrain-tool-chip"
                  aria-pressed={handle === k}
                  disabled={disabled}
                  onClick={() => {
                    setMoving(false);
                    setHandle(handle === k ? undefined : k);
                  }}
                >
                  {k === 'vertex' ? '拖动拐点' : k === 'height' ? '拉动山峰' : '拖动山脚'}
                </button>
              ) : null,
            )}
        </div>
        <p className="terrain-hint" role="status">
          {painted?.length
            ? `已刷 ${painted.length} 列`
            : ring.length === 0
              ? '尚未圈选'
              : !usable
                ? '轮廓需要 3 至 256 个拐点，请重新圈选'
                : `${ring.length} 个拐点 · X ${ring[0]![0]} / Z ${ring[0]![1]}`}
        </p>
        <AreaCoordinates
          key={id ?? 'new'}
          disabled={disabled}
          ring={ring}
          choose={(outline) => {
            setRing(outline);
            setPoint(undefined);
            setHandle(undefined);
            setMoving(false);
            setMode('outline');
          }}
        />
        <Property label="名称">
          <input
            className="terrain-input"
            aria-label="区域名称"
            placeholder={titles[kind]}
            value={name}
            maxLength={96}
            onChange={(e) => setName(e.target.value)}
          />
        </Property>
        {(kind === 'wooded' || kind === 'mountain') && numberField('height', '山高')}
        {(kind === 'wooded' || kind === 'forest') && numberField('density', '密度 %')}
        {(kind === 'wooded' || kind === 'forest') && numberField('understory', '林下蕨类 %')}
        {kind === 'lake' && (
          <>
            {numberField('level', '水面 Y')}
            {numberField('depth', '湖深')}
            {numberField('reeds', '岸边芦苇 %')}
          </>
        )}
        {kind !== 'reserve' && numberField('feather', '边缘过渡')}
        {kind !== 'reserve' && kind !== 'lake' && numberField('seed', '种子')}
        <div className="terrain-btn-row">
          <ToolButton
            icon={active ? Eye : Plus}
            disabled={!usable || disabledDraft}
            label={active ? '预览修改' : '预览圈地'}
            onClick={previewArea}
          />
          {active && (
            <ToolButton
              icon={Trash2}
              disabled={disabled}
              label="移除区域"
              onClick={() => onAction({ op: 'deleteArea', id: active.id })}
            />
          )}
        </div>
        <p className="terrain-hint">
          有方块变化时先预览再应用。仅保存范围时直接记入撤销记录。
          {data.edit.worldProject
            ? '请让要修改的区域与树冠完整落在当前窗口内。远处独立区域会保留，可返回原处精修。'
            : '区域与手种树合计跨度不超过 126 格。'}
        </p>
      </Foldout>
      <Foldout label={`已有区域 · ${areas.length}`}>
        <div className="terrain-btn-row">
          {areas.map((a) => (
            <button
              className="terrain-tool-chip"
              key={a.id}
              disabled={disabled}
              aria-pressed={a.id === id}
              onClick={() => choose(a)}
            >
              {a.name} · {titles[a.recipe.kind]}
            </button>
          ))}
        </div>
      </Foldout>
      <Foldout label={`独立手种树 · ${pins.length}`}>
        <p className="terrain-hint">
          {coords ? `落点 X ${coords[0]} / Z ${coords[1]}` : '在地表单击选择落点'} · 林区重算时保留
        </p>
        <ToolButton
          icon={Trees}
          label="预览手种树"
          disabled={disabled || !coords}
          onClick={() => coords && onAction({ op: 'tree', at: coords, remove: false, tree })}
        />
        <button
          className="terrain-mini-btn"
          disabled={disabled || !coords}
          onClick={() => coords && onAction({ op: 'retainTree', at: coords })}
        >
          保留林中这棵树
        </button>
        <ul className="terrain-list">
          {pins.map((at) => (
            <li key={at.join(',')} className="terrain-item-meta">
              X {at[0]} / Z {at[1]}
              <button
                className="terrain-mini-btn"
                disabled={disabled || !coords}
                onClick={() => coords && onAction({ op: 'moveTree', at, to: coords })}
              >
                移到落点
              </button>
              <button
                className="terrain-mini-btn"
                disabled={disabled}
                onClick={() => onAction({ op: 'tree', at, remove: true })}
              >
                移除手种树
              </button>
            </li>
          ))}
        </ul>
      </Foldout>
    </>
  );
}
