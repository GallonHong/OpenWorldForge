import { memo, useId } from 'react';
import type { CityPreview, GridPoint, XYZ } from '@owf/client';
import { uses, purposes } from './joint-edit';
import { tierColor, tierNames } from './town-map';
import type { CityMapState } from './city-edit';
const line3 = (points: XYZ[]) => points.map(([x, , z]) => [x + 0.5, z + 0.5].join(',')).join(' ');
const line = (points: GridPoint[]) =>
  points.map(([x, z]) => [x + 0.5, z + 0.5].join(',')).join(' ');
const cells = (points: GridPoint[]) =>
  points.map(([x, z]) => 'M' + x + ' ' + z + 'h1v1h-1z').join('');
export const CityOverlay = memo(function CityOverlay({
  data,
  state,
}: {
  data?: CityPreview;
  state?: CityMapState;
}) {
  const { show, focus } = state ?? {
    show: { streets: true, lots: true, buildings: true, entrances: true },
    focus: {},
  };
  const selected = focus.lot;
  const clip = 'road-' + useId().replaceAll(':', '');
  const graded = data?.streets.some((s) => s.tier);
  const surface = data && show.streets ? cells(data.roadCells) : '';
  return (
    <g className="city-overlay" data-interactive={!!state && !state.sketch}>
      {show.streets && data && (
        <g>
          <path d={surface} className="city-road" />
          {graded && (
            <defs>
              <clipPath id={clip}>
                <path d={surface} />
              </clipPath>
            </defs>
          )}
          {data.streets.map((s, i) => (
            <polyline
              key={i}
              className={s.tier ? 'town-street' : 'city-centerline'}
              data-tier={s.tier}
              data-road={s.grade ? s.id : undefined}
              data-focused={!!s.grade && focus.road === s.id}
              data-width={s.width}
              style={
                s.tier
                  ? {
                      stroke:
                        s.grade && focus.road === s.id ? 'var(--ui-focus)' : tierColor[s.tier],
                      strokeWidth: Math.max(0.7, s.width - 0.53),
                      clipPath: 'url(#' + clip + ')',
                    }
                  : undefined
              }
              aria-label={s.tier ? tierNames[s.tier] + ' · 宽 ' + s.width + ' 格' : undefined}
              data-manual={s.manual}
              points={line3(s.points)}
            />
          ))}
          {!graded &&
            data.junctions.map(([x, , z], i) => (
              <circle key={i} className="city-junction" cx={x + 0.5} cy={z + 0.5} r={0.87} />
            ))}
        </g>
      )}
      {show.lots &&
        data?.lots.map((lot, i) => (
          <g key={lot.id}>
            <path
              data-lot={lot.id}
              className="city-lot"
              data-selected={selected === lot.id}
              d={cells(lot.cells)}
            >
              <title>
                地块 {i + 1} · {lot.cells.length} 格{lot.reason ? ' · ' + lot.reason : ''}
              </title>
            </path>
            <path className="city-frontage" d={cells(lot.frontage)} />
          </g>
        ))}
      {show.buildings &&
        data?.buildings.map((b) => (
          <rect
            key={b.lotId}
            className="city-building"
            data-place-kind={data?.places?.find((p) => p.lotId === b.lotId)?.kind}
            data-pinned={state?.retained.has(b.lotId)}
            data-lot={b.lotId}
            data-selected={selected === b.lotId}
            x={b.origin[0]}
            y={b.origin[2]}
            width={b.size[0]}
            height={b.size[2]}
            rx={0.35}
          >
            <title>
              商铺 · 第 {b.version} 版 · 入口 {b.entrance.join(', ')}
            </title>
          </rect>
        ))}
      {show.entrances &&
        data?.buildings.map((b) => (
          <g key={b.lotId}>
            <polyline className="city-access" points={line3([b.entrance, ...b.path])} />
            <circle
              className="city-door"
              data-lot={b.lotId}
              r={0.78}
              cx={b.entrance[0] + 0.5}
              cy={b.entrance[2] + 0.5}
            >
              <title>入口 {b.entrance.join(', ')}</title>
            </circle>
          </g>
        ))}
      {show.streets &&
        state?.streets.map((s) => (
          <polyline className="city-fixed" key={s.id} data-street={s.id} points={line(s.points)} />
        ))}
      {data?.issues.map(
        ({ at, message }, i) =>
          at && (
            <circle key={i} className="city-risk" r={1.3} cx={at[0] + 0.5} cy={at[1] + 0.5}>
              <title>{message}</title>
            </circle>
          ),
      )}
      {state?.protected?.map(([[x, , z], [a, , b]], i) => (
        <rect
          key={'keep-' + i}
          x={x}
          y={z}
          width={a - x + 1}
          height={b - z + 1}
          fill="#f890ba"
          fillOpacity={0.25}
          stroke="#f890ba"
          strokeWidth={0.35}
        />
      ))}
      {data?.joint && <JointOverlay state={state} review={data.joint} />}
      {focus.at && (
        <circle className="city-focus" r={3.3} cx={focus.at[0] + 0.5} cy={focus.at[1] + 0.5} />
      )}
    </g>
  );
});
export function CitySketch({ state, hover }: { state: CityMapState; hover?: GridPoint }) {
  const sketch = state.sketch;
  if (!sketch) return null;
  const last = sketch.points.at(-1);
  return (
    <g className="city-sketch">
      <polyline
        points={line(sketch.points)}
        style={{ strokeWidth: sketch.width }}
        className="city-width"
      />
      <polyline points={line(sketch.points)} />
      {last && hover && <polyline points={line([last, hover])} strokeDasharray="4 4" />}
      {sketch.points.map(([x, z], i) => (
        <circle key={i} cx={x + 0.5} cy={z + 0.5} r={i === 0 ? 1.25 : 0.95} />
      ))}
    </g>
  );
}
function JointOverlay({
  state,
  review,
}: {
  state?: CityMapState;
  review: NonNullable<CityPreview['joint']>;
}) {
  const current = review.objects.find(
    (o) => o.id === state?.focus.object || o.lotId === state?.focus.lot,
  );
  const journey = review.routes.find((r) => r.id === state?.focus.journey);
  const colors = { linked: '#51e8e4', direct: '#ffe85a', protected: '#f890ba', review: '#e5d1ff' };
  return (
    <g className="joint-map">
      {state?.show.buildings !== false &&
        review.objects.map((o) => {
          const [[x, , z], [x1, , z1]] = o.bounds;
          return (
            <g key={o.id}>
              <rect
                aria-label={'联合建筑 · ' + uses[o.use]}
                x={x}
                y={z}
                width={x1 - x + 1}
                height={z1 - z + 1}
                rx={0.36}
                data-object={o.id}
                data-level={o.level}
                data-active={o === current}
                data-locked={o.locked}
                data-removed={o.state === 'removed'}
              >
                <title>
                  {uses[o.use]} · {o.level === 'asset' ? '素材' : o.level + ' 白模'} ·{' '}
                  {o.doors.length} 个入口
                </title>
              </rect>
              {state?.labels && (
                <text className="joint-callout" x={(x + x1 + 1) / 2} y={(z + z1 + 1) / 2 + 0.7}>
                  {uses[o.use]}
                </text>
              )}
            </g>
          );
        })}
      {state?.show.entrances !== false &&
        review.objects.map((o) => (
          <g key={o.id}>
            {o.doors.map((d) => (
              <g key={d.id}>
                {!d.reserved && <polyline points={line3([d.at, ...d.path])} />}
                <circle
                  data-object={o.id}
                  data-door={d.id}
                  data-active={current === o && state?.focus.door === d.id}
                  data-reserved={d.reserved}
                  r={0.84}
                  cx={d.at[0] + 0.5}
                  cy={d.at[2] + 0.5}
                >
                  <title>
                    {uses[o.use]} · {purposes[d.purpose]} · {d.at.join(', ')}
                    {d.reserved ? '（预留）' : ''}
                  </title>
                </circle>
              </g>
            ))}
          </g>
        ))}
      {current &&
        state?.show.buildings &&
        current.support.map(([x, y, z], i) => (
          <rect key={i} x={x + 0.15} y={z + 0.15} width={0.7} height={0.7} fill="#b9a2f2">
            <title>
              支撑 {x}, {y}, {z}
            </title>
          </rect>
        ))}
      {review.affected.map(({ bounds: [[x, , z], [x1, , z1]], effect }, i) => (
        <rect
          className="joint-border"
          stroke={colors[effect]}
          key={i}
          x={x - 0.35}
          y={z - 0.35}
          width={x1 - x + 1.7}
          height={z1 - z + 1.7}
        />
      ))}
      {journey && (
        <polyline className="joint-path" data-path-id={journey.id} points={line3(journey.path)} />
      )}
    </g>
  );
}
