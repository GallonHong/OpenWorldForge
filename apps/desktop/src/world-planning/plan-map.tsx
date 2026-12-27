import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { TownLabels, TownRoadLegend } from './TownLabels';
import { placeKey, tierNames } from './town-map';
import { CityOverlay, CitySketch } from './CityOverlay';
import type { CityMapState } from './city-edit';
import { surfaceMaterials } from '@owf/client';
import { EDGE, labels, locate, moved, SIZE, type Handle } from './plan-edit';
import type { GridPoint, PlanKind, PlanPreview, PlanRegion } from './types';

const palette = [
  '#4c6556',
  '#62795a',
  '#829362',
  '#a2a66f',
  '#b6ae7f',
  '#b19c76',
  '#a39481',
  '#b8ada0',
  '#d6d1c6',
  '#f1f1e9',
];
const waterColor = '#3996cf';
const treeColor = '#063c32';
const plantColor = '#aef15b';
const decorationColor = '#f6b593';
const reserveColor = '#ffcd58';
const roadColor = '#cf9de6';
const leakColor = '#ff4837';

export function summarize({ columns }: PlanPreview) {
  let min = Infinity,
    max = -Infinity,
    water = 0,
    trees = 0,
    reserved = 0,
    leaks = 0;
  for (const [height, level, tree, reserve, leak] of columns) {
    min = Math.min(min, height);
    max = Math.max(max, height);
    if (level !== null) water++;
    if (tree) trees++;
    if (reserve) reserved++;
    if (leak) leaks++;
  }
  return { min, max, water, trees, reserved, leaks };
}

function Raster({ preview, stats }: { preview: PlanPreview; stats: ReturnType<typeof summarize> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = ref.current!.getContext('2d')!;
    paintPlan(ctx, preview, stats);
  }, [preview, stats]);
  return <canvas ref={ref} width={SIZE * 6} height={SIZE * 6} aria-hidden="true" />;
}

export type Drawing = { kind: PlanKind; hole: boolean; points: GridPoint[] };
export type Drag = {
  id: number;
  start: GridPoint;
  handle?: Handle;
  region: PlanRegion;
  next: PlanRegion;
};
type MapProps = {
  city?: CityMapState;
  picked?: GridPoint;
  onPick?: (p: GridPoint) => void;
  regions: PlanRegion[];
  selection?: number;
  preview?: PlanPreview;
  drawing?: Drawing;
  drag?: Drag;
  outlines: boolean;
  grid: boolean;
  onSelect: (id?: number) => void;
  onDrag: (drag?: Drag) => void;
  onMove: (region: PlanRegion) => void;
  onPoint: (point: GridPoint) => void;
  onFinish: () => void;
};

const ticks = [-64, -32, 0, 32, 64];

export function PlanMap({
  city,
  picked,
  onPick,
  regions,
  selection,
  preview,
  drawing,
  drag,
  outlines,
  grid,
  onSelect,
  onDrag,
  onMove,
  onPoint,
  onFinish,
}: MapProps) {
  const [hover, setHover] = useState<ReturnType<typeof locate>>();
  const stats = useMemo(() => preview && summarize(preview), [preview]);
  const material = hover && preview?.materials?.[hover.index];
  const sample = hover && preview?.columns[hover.index];
  const roadInfo = useMemo(() => {
    const cityRoads = new Set(
      preview?.city?.roadCells.map(([x, z]) => (z + EDGE) * SIZE + x + EDGE),
    );
    const levels = new Map<number, number>();
    const roadTypes = new Map<number, string>();
    for (const street of preview?.city?.streets ?? [])
      for (const [x, y, z] of street.points) {
        const index = (z + EDGE) * SIZE + x + EDGE;
        levels.set(index, y);
        if (street.tier)
          roadTypes.set(index, tierNames[street.tier] + ' · 宽 ' + street.width + ' 格');
      }
    return { cityRoads, levels, roadTypes };
  }, [preview]);
  const streetLevel = hover && roadInfo.levels.get(hover.index);
  const visiblePlaces =
    city?.labels && !drawing && !city.sketch ? preview?.city?.places : undefined;
  const focusLot = city?.focus.lot;
  const focusedPlace = focusLot ? visiblePlaces?.find((p) => p.lotId === focusLot) : undefined;
  const roadType = hover && roadInfo.roadTypes.get(hover.index);
  const cityRoad = hover && roadInfo.cityRoads.has(hover.index);
  const selected = drag?.next ?? regions.find((r) => r.id === selection);
  const shown = selected ? [...regions.filter((r) => r.id !== selected.id), selected] : regions;
  const [x, z] = (drawing || drag ? hover?.vertex : hover?.column) ?? ['—', '—'];
  const position = (e: PointerEvent<SVGSVGElement>) =>
    locate(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY);
  function begin(e: PointerEvent<SVGSVGElement>) {
    if (!e.isPrimary || e.button !== 0 || drag) return;
    e.currentTarget.focus({ preventScroll: true });
    const { vertex, column } = position(e);
    const target = e.target as SVGElement;
    if (drawing) {
      if (target.hasAttribute('data-close')) onFinish();
      else onPoint(vertex);
      return;
    }
    if (city?.sketch) {
      city.add(column);
      return;
    }
    if (onPick) {
      onPick(column);
      return;
    }
    if (city) {
      const lot = target.dataset.lot;
      const road = target.dataset.road;
      const { object, door } = target.dataset;
      city.select(object ? { object, door, lot } : lot ? { lot } : road ? { road } : {});
      const region = object
        ? preview?.city?.joint?.objects.find((o) => o.id === object)?.regionId
        : lot
          ? preview?.city?.lots.find((l) => l.id === lot)?.regionId
          : Number(target.dataset.region);
      if (
        region !== undefined &&
        regions.some((r) => r.kind === 'reserve' && r.id === region && r.enabled)
      )
        onSelect(region);
      return;
    }
    if (!outlines) return;
    const region = regions.find((r) => r.id === Number(target.dataset.region));
    onSelect(region?.id);
    if (!region) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const handle =
      target.dataset.ring === undefined
        ? undefined
        : { ring: Number(target.dataset.ring), index: Number(target.dataset.index) };
    onDrag({ id: e.pointerId, start: vertex, region, next: region, handle });
  }
  return (
    <div className="wp-map-pane">
      <div className="wp-readout">
        <span>
          <b>X</b> {x}
        </span>
        <span>
          <b>Z</b> {z}
        </span>
        {sample && !drag && !drawing && (
          <span>
            地表 Y {sample[0]}
            {sample[1] !== null && ' · 水位 ' + sample[1]}
            {material && ' · ' + surfaceMaterials[material][0]}
            {roadType
              ? ' · ' + roadType
              : cityRoad
                ? ' · 城市道路'
                : hover && preview?.roads?.[hover.index] && ' · 道路避让'}
            {typeof streetLevel === 'number' && ' · 路面 Y ' + streetLevel}
            {hover && preview?.nature?.pinned.includes(hover.index) && ' · 保留树'}
            {hover && preview?.nature?.reeds.includes(hover.index) && ' · 芦苇'}
            {hover && preview?.nature?.footprint.includes(hover.index) && ' · 挖填范围'}
            {hover && preview?.details?.[hover.index] === 'plant' && ' · 蕨'}
            {hover && preview?.details?.[hover.index] === 'decoration' && ' · 苔藓地毯'}
            {sample[2] && ' · 树位'}
            {sample[3] && ' · 预留'}
            {sample[4] && ' · 外泄风险'}
          </span>
        )}
        <span>{drag || drawing ? '格边' : '128 × 128 格'}</span>
      </div>
      <div className="wp-stage">
        <div className="wp-chart">
          {ticks.map((t) => (
            <span key={t} className="wp-xtick" style={{ left: ((t + EDGE) * 100) / SIZE + '%' }}>
              {t}
            </span>
          ))}
          {ticks.map((t) => (
            <span key={t} className="wp-ztick" style={{ top: ((t + EDGE) * 100) / SIZE + '%' }}>
              {t}
            </span>
          ))}
          <span className="wp-north">↑ 北</span>
          <span className="wp-east">+X →</span>
          <span className="wp-south">+Z ↓</span>
          {stats && preview && <Raster preview={preview} stats={stats} />}
          <svg
            viewBox="-64 -64 128 128"
            tabIndex={0}
            aria-label="河谷规划图"
            className="wp-overlay"
            data-drawing={!!drawing || !!city?.sketch}
            data-view={city ? 'city' : onPick ? 'nature' : 'regions'}
            onPointerDown={begin}
            onPointerMove={(e) => {
              const point = position(e);
              setHover(point);
              if (drag?.id === e.pointerId)
                onDrag({
                  ...drag,
                  next: moved(drag.region, drag.start, point.vertex, drag.handle),
                });
            }}
            onPointerUp={(e) => {
              if (drag?.id !== e.pointerId) return;
              const next = moved(drag.region, drag.start, position(e).vertex, drag.handle);
              if (next !== drag.region) onMove(next);
              onDrag();
            }}
            onPointerLeave={() => setHover(undefined)}
            onPointerCancel={() => onDrag()}
            onLostPointerCapture={() => onDrag()}
          >
            {grid && (
              <g className="wp-grid">
                {[-48, -32, -16, 0, 16, 32, 48].map((n) => (
                  <path key={n} d={`M${n} -64v128M-64 ${n}h128`} opacity={n ? 0.2 : 0.5} />
                ))}
              </g>
            )}
            {outlines &&
              shown.map((r) => {
                const active = selection === r.id;
                const rings = [r.outer, ...r.holes];
                return (
                  <g key={r.id} data-kind={r.kind} opacity={r.enabled ? 1 : 0.46}>
                    <path
                      data-region={r.id}
                      className="wp-boundary"
                      data-selected={active}
                      fillRule="evenodd"
                      d={rings.map((ring) => 'M' + ring.join('L') + 'Z').join(' ')}
                      strokeDasharray={r.enabled ? undefined : '4 4'}
                      fillOpacity={preview ? 0.06 : active ? 0.32 : 0.22}
                    >
                      <title>
                        {r.name} · {labels[r.kind]}
                      </title>
                    </path>
                    {active &&
                      !drawing &&
                      !city &&
                      !onPick &&
                      rings.map((ring, ri) =>
                        ring.map(([cx, cy], i) => (
                          <circle
                            key={ri + ':' + i}
                            cx={cx}
                            cy={cy}
                            r="1.05"
                            className="wp-handle"
                            data-region={r.id}
                            data-ring={ri}
                            data-index={i}
                          />
                        )),
                      )}
                  </g>
                );
              })}
            {(city || preview?.city) && (
              <CityOverlay data={preview?.city} state={drawing ? undefined : city} />
            )}
            {city?.sketch && <CitySketch state={city} hover={hover?.column} />}
            {picked && (
              <circle className="wp-picked" cx={picked[0] + 0.5} cy={picked[1] + 0.5} r={1.75} />
            )}
            {drawing && (
              <g data-kind={drawing.kind} className="wp-sketch">
                <polyline points={drawing.points.join(' ')} />
                {drawing.points.length > 0 && hover && (
                  <polyline
                    points={[drawing.points.at(-1), hover.vertex, drawing.points[0]].join(' ')}
                    strokeDasharray="4 4"
                  />
                )}
                {drawing.points.map(([cx, cy], i) => (
                  <circle
                    key={i}
                    cx={cx}
                    cy={cy}
                    r={i === 0 ? 1.45 : 0.9}
                    data-close={i === 0 && drawing.points.length > 2 ? '' : undefined}
                  />
                ))}
              </g>
            )}
          </svg>
          {!!visiblePlaces?.length && city && (
            <TownLabels
              places={visiblePlaces}
              selected={city.focus.place ?? (focusedPlace && placeKey(focusedPlace))}
              onSelect={(place) => {
                city.select({ place: placeKey(place), lot: place.lotId });
                onSelect(place.regionId);
              }}
            />
          )}
        </div>
      </div>
      {!stats && <div className="wp-legend" aria-hidden="true" />}
      {stats && city && (
        <div className="wp-legend city-legend">
          {city.show.streets &&
            (preview?.city?.streets.some((s) => s.tier) ? (
              <TownRoadLegend preview={preview.city} />
            ) : (
              <>
                <span>
                  <i style={{ background: '#e7e4d6' }} />
                  道路
                </span>
                <span>
                  <i style={{ background: '#6adffc' }} />
                  手绘路线
                </span>
              </>
            ))}
          {city.show.lots && (
            <span>
              <i style={{ background: '#f6ca72' }} />
              地块
            </span>
          )}
          {city.show.buildings && (
            <span>
              <i style={{ background: '#d67651' }} />
              {preview?.city?.places?.length ? '建筑' : '商铺'}
            </span>
          )}
          {city.show.entrances && (
            <span>
              <i style={{ background: '#68f3bd' }} />
              入口与接路
            </span>
          )}
        </div>
      )}
      {stats && !city && (
        <div className="wp-legend">
          <span>
            <i className="wp-gradient" />
            地表 {stats.min}–{stats.max}
          </span>
          <span>
            <i style={{ background: waterColor }} />
            水面 {stats.water}
          </span>
          <span>
            <i style={{ background: treeColor }} />
            树位 {stats.trees}
          </span>
          <span>
            <i style={{ background: reserveColor }} />
            预留 {stats.reserved}
          </span>
          {!!preview?.roads?.some(Boolean) && (
            <span>
              <i style={{ background: roadColor }} />
              道路
            </span>
          )}
          {!!preview?.stats?.plants && (
            <span>
              <i style={{ background: plantColor }} />
              植物 {preview.stats.plants}
            </span>
          )}
          {!!preview?.stats?.decorations && (
            <span>
              <i style={{ background: decorationColor }} />
              装饰 {preview.stats.decorations}
            </span>
          )}
          {!!preview?.nature?.pinned.length && (
            <span>
              <i style={{ background: '#ffcf49' }} />
              保留树 {preview.nature.pinned.length}
            </span>
          )}
          {!!preview?.nature?.reeds.length && (
            <span>
              <i style={{ background: '#c8e675' }} />
              芦苇 {preview.nature.reeds.length}
            </span>
          )}
          {!!preview?.nature?.footprint.length && (
            <span>
              <i style={{ background: '#ffb365' }} />
              挖填 {preview.nature.footprint.length}
            </span>
          )}
          {!!preview?.stats?.painted && <span>材质 {preview.stats.painted}</span>}
          <span
            className={stats.leaks ? 'wp-warning' : ''}
            title="依据相邻地表判断的二维风险，未模拟流体"
          >
            <i style={{ background: leakColor }} />
            外泄风险 {stats.leaks}
          </span>
        </div>
      )}
    </div>
  );
}

export function paintPlan(
  ctx: CanvasRenderingContext2D,
  preview: PlanPreview,
  stats = summarize(preview),
) {
  const range = Math.max(1, stats.max - stats.min);
  const cityRoads = new Set(preview.city?.roadCells.map(([x, z]) => (z + EDGE) * SIZE + x + EDGE));
  const pinned = new Set(preview.nature?.pinned),
    reeds = new Set(preview.nature?.reeds),
    footprint = new Set(preview.nature?.footprint);
  preview.columns.forEach(([height, level, tree, reserve, leak], i) => {
    const x = (i % SIZE) * 6,
      y = Math.floor(i / SIZE) * 6;
    const band = Math.round(((palette.length - 1) * (height - stats.min)) / range);
    const material = preview.materials?.[i];
    ctx.fillStyle =
      level !== null ? waterColor : material ? surfaceMaterials[material][1] : palette[band]!;
    ctx.fillRect(x, y, 6, 6);
    if (footprint.has(i)) {
      ctx.fillStyle = '#ffb36590';
      ctx.fillRect(x, y, 6, 6);
    }
    if (reserve && !preview.city) {
      ctx.fillStyle = reserveColor;
      for (let j = 0; j < 6; j++) ctx.fillRect(x + j, y + 5 - j, 1, 2);
    }
    if (preview.roads?.[i] && !cityRoads.has(i)) {
      ctx.fillStyle = roadColor;
      ctx.fillRect(x, y + 1, 6, 4);
    }
    const detail = preview.details?.[i];
    if (detail) {
      ctx.fillStyle = detail === 'plant' ? plantColor : decorationColor;
      if (detail === 'plant') {
        ctx.fillRect(x + 2, y + 1, 2, 4);
        ctx.fillRect(x + 1, y + 2, 4, 2);
      } else ctx.fillRect(x + 1, y + 1, 4, 3);
    }
    if (tree) {
      ctx.fillStyle = treeColor;
      ctx.fillRect(x + 1, y + 1, 4, 4);
    }
    if (reeds.has(i)) {
      ctx.fillStyle = '#c8e675';
      ctx.fillRect(x + 1, y + 1, 2, 4);
      ctx.fillRect(x + 4, y, 1, 5);
    }
    if (pinned.has(i)) {
      ctx.fillStyle = '#ffcf49';
      ctx.beginPath();
      ctx.arc(x + 3, y + 3, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
    if (leak) {
      ctx.fillStyle = leakColor;
      ctx.fillRect(x, y, 6, 6);
    }
  });
}
