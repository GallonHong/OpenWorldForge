import { useLayoutEffect, useState } from 'react';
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
  doc: TerrainDocument;
  onAction: (a: TerrainAction) => void;
  disabled: boolean;
};
export function TerrainPanelAreas(props: Props) {
  const key = [props.initialPage, props.data?.edit?.worldProject?.source.sourceId].join('/');
  return <AreaControls key={key} {...props} />;
}
function AreaControls({ capture, box, data, hit, doc, onAction, initialPage, disabled }: Props) {
  const procedural = initialPage === 'procedural';
  const [kind, setKind] = useState<AreaRecipe['kind']>(procedural ? 'wooded' : 'forest');
  const [params, setParams] = useState<Params>({
    height: 5,
    density: 70,
    depth: 3,
    level: hit?.[1] ?? data?.min[1] ?? 63,
    seed: 1898,
    feather: 2,
  });
  const [name, setName] = useState('');
  const [id, setId] = useState<number>();
  const [ring, setRing] = useState<Point[]>([]);
  const [point, setPoint] = useState<Point>();
  const [moving, setMoving] = useState(false);
  const areas = doc.areas ?? [],
    pins = doc.pins ?? [];
  const active = areas.find((a) => a.id === id);
  function choose(a?: TerrainArea) {
    setMoving(false);
    setId(a?.id);
    setName(a?.name ?? '');
    setRing(a?.outline ?? []);
    setPoint(undefined);
    if (a) {
      setKind(a.recipe.kind);
      setParams((p) => ({ ...p, ...a.recipe, feather: a.feather, seed: a.seed }));
    }
  }
  useLayoutEffect(() => {
    if (!capture) return;
    capture.current = (stroke) => {
      if (!disabled) {
        const points = outlineOf(stroke.samples);
        if (points.length === 1) setPoint(points[0]);
        else if (moving) {
          const dx = Math.round(stroke.end[0] - stroke.start[0]);
          const dz = Math.round(stroke.end[1] - stroke.start[1]);
          setRing((prev) => prev.map(([x, z]) => [x + dx, z + dz]));
          setMoving(false);
        } else {
          if (!id && ring.length === 0 && kind === 'lake')
            setParams((p) => ({ ...p, level: stroke.hitY }));
          setRing(points);
          setPoint(undefined);
        }
      }
      return true;
    };
    return () => {
      capture.current = null;
    };
  }, [capture, disabled, moving, id, ring.length, kind]);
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
  const usable = ring.length >= 3 && ring.length <= 256;
  const disabledDraft = disabled || (id !== undefined && !active);
  return (
    <>
      <Foldout label={procedural ? '当前地形 · 生成预设' : '当前地形 · 生态圈选'}>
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
              onClick={() => setKind(k)}
            >
              {titles[k]}
            </button>
          ))}
        </div>
        <div className="terrain-hint">
          {moving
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
            onClick={() => setMoving(!moving)}
          >
            拖动平移
          </button>
        </div>
        <p className="terrain-hint" role="status">
          {ring.length === 0
            ? '尚未圈选'
            : !usable
              ? '轮廓需要 3 至 256 个拐点，请重新圈选'
              : `${ring.length} 个拐点 · X ${ring[0]![0]} / Z ${ring[0]![1]}`}
        </p>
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
        {kind === 'lake' && (
          <>
            {numberField('level', '水面 Y')}
            {numberField('depth', '湖深')}
          </>
        )}
        {kind !== 'reserve' && numberField('feather', '边缘过渡')}
        {kind !== 'reserve' && kind !== 'lake' && numberField('seed', '种子')}
        <div className="terrain-btn-row">
          <ToolButton
            icon={active ? Eye : Plus}
            disabled={!usable || disabledDraft}
            label={active ? '预览修改' : '预览圈地'}
            onClick={() =>
              onAction({
                op: 'putArea',
                area: {
                  id,
                  name: name.trim() || titles[kind],
                  recipe: recipe(kind, params),
                  outline: ring,
                  seed: params.seed,
                  feather: params.feather,
                },
              })
            }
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
          有方块变化时先预览再应用。仅保存范围时直接记入撤销记录。区域与手种树合计跨度不超过 126
          格。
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
          onClick={() => coords && onAction({ op: 'tree', at: coords, remove: false })}
        />
        <ul className="terrain-list">
          {pins.map((at) => (
            <li key={at.join(',')} className="terrain-item-meta">
              X {at[0]} / Z {at[1]}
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
