import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Anchor, Beer, Binoculars, Fish } from 'lucide-react';
import type { CityPlace, CityPreview } from '@owf/client';
import { placeInfo, placeKey, callouts, tiers, tierColor, tierNames } from './town-map';
import type { CityMapState } from './city-edit';
const icons = { pier: Anchor, fishMarket: Fish, tavern: Beer, lookout: Binoculars };
export function TownLabels({
  places,
  selected,
  onSelect,
}: {
  places: CityPlace[];
  selected?: string;
  onSelect: (p: CityPlace) => void;
}) {
  const overlay = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(0);
  useLayoutEffect(() => {
    const el = overlay.current!;
    const observe = new ResizeObserver(() => setSize(el.clientWidth));
    observe.observe(el);
    setSize(el.clientWidth);
    return () => observe.disconnect();
  }, []);
  const items = useMemo(() => callouts(places, size, selected), [places, size, selected]);
  return (
    <div className="town-labels" ref={overlay} role="group" aria-label="地图场所">
      <svg className="town-leaders" aria-hidden>
        {items.map(({ place, key, x, y, side, center }) => {
          const left = side === 'left',
            edge = left ? -27 : size + 27;
          return (
            <g
              key={key}
              data-selected={selected === key}
              style={{ color: placeInfo[place.kind].color }}
            >
              <polyline
                points={[
                  [edge, center],
                  [left ? -8 : size + 8, center],
                  [x, y],
                ].join(' ')}
              />
              <circle cx={x} cy={y} r={selected === key ? 5 : 3.5} />
            </g>
          );
        })}
      </svg>
      {items.map(({ place, key, center, side }) => {
        const info = placeInfo[place.kind],
          Icon = icons[place.kind];
        return (
          <button
            type="button"
            key={key}
            data-side={side}
            data-place={place.kind}
            aria-pressed={selected === key}
            aria-label={'查看' + info.name + ' · ' + place.at.join(', ')}
            style={{ top: center, color: info.color }}
            title={info.purpose}
            onClick={() => onSelect(place)}
          >
            <Icon size={15} />
            {info.name}
          </button>
        );
      })}
    </div>
  );
}
export function TownRoadLegend({ preview }: { preview: CityPreview }) {
  return (
    <div className="town-road-legend" role="group" aria-label="道路分级图例">
      {tiers(preview).map((row) => (
        <span key={row.tier} data-tier={row.tier}>
          <i style={{ background: tierColor[row.tier] }} />
          {row.name} {row.width} 格
        </span>
      ))}
    </div>
  );
}
const roadAdvice = {
  main: '主街尽量沿等高线绕坡。',
  lane: '邻里路优先接入缓坡。',
  path: '步行小径可更灵活地顺坡连接。',
  pier: '桥下水域不计入挖填。',
};
export function TownGrade({
  streets,
  map,
}: {
  streets: CityPreview['streets'];
  map: Pick<CityMapState, 'select' | 'focus'>;
}) {
  const routes = streets.filter((s) => s.grade);
  if (!routes.length) return null;
  const route = routes.find((s) => s.id === map.focus.road);
  const g = route?.grade;
  const advice =
    (route?.tier ? roadAdvice[route.tier] : '点图中道路或从列表选择。') +
    ' 若高差或挖填超限，请调整路线或分区。';
  return (
    <div className="town-grade">
      <label title={advice}>
        道路高差
        <select
          aria-label="道路高差"
          value={route?.id ?? ''}
          onChange={(event) => map.select({ road: event.currentTarget.value || undefined })}
        >
          <option value="">点选道路查看</option>
          {routes.map((s, i) => (
            <option key={s.id} value={s.id}>
              {s.tier ? tierNames[s.tier] : s.manual ? '手绘路' : '道路'} {i + 1} · 高差{' '}
              {s.grade!.relief} 格
            </option>
          ))}
        </select>
      </label>
      {route && g && (
        <div
          role="group"
          aria-label="所选道路坡度"
          className="town-grade-data"
          data-road={route.id}
        >
          <span title={advice}>
            累计上升 <b>{g.ascent}</b> 格 · 下降 <b>{g.descent}</b> 格 · 回头弯 {g.switchbacks} 处
          </span>
          <span title="按道路中心线取最大高差，不足 8 格时按实际长度。">
            单步高差 {g.maxStep} 格
            {g.maxRunRise !== undefined && ` · 连续 8 格内高差最大 ${g.maxRunRise} 格`}
          </span>
          <span title="统计整幅路面单点的最大开挖深度和填高，不计桥下水域。">
            最大挖深 {g.maxCut} 格 · 填高 {g.maxFill} 格 · 路宽 {route.width} 格
          </span>
        </div>
      )}
    </div>
  );
}
export function TownPlaceList({
  places,
  map,
  selectRegion,
}: {
  places: CityPlace[];
  map: CityMapState;
  selectRegion: (id: number) => void;
}) {
  return (
    <div className="town-place-list" role="group" aria-label="沿街场所">
      {(Object.keys(icons) as CityPlace['kind'][]).map((kind) => {
        const matching = places.filter((p) => p.kind === kind);
        if (!matching.length) return null;
        const index = matching.findIndex(
          (p) => placeKey(p) === map.focus.place || (p.lotId && p.lotId === map.focus.lot),
        );
        const Icon = icons[kind],
          info = placeInfo[kind];
        return (
          <button
            key={kind}
            type="button"
            aria-pressed={index >= 0}
            title={matching.length > 1 ? '单击依次查看' + info.name : info.purpose}
            onClick={() => {
              const next = matching[(index + 1) % matching.length]!;
              selectRegion(next.regionId);
              map.select({ lot: next.lotId, place: placeKey(next) });
            }}
          >
            <Icon size={15} color={info.color} />
            {info.name}
            {matching.length > 1 ? ' × ' + matching.length : ''}
          </button>
        );
      })}
    </div>
  );
}
export function TownDetail({ place }: { place: CityPlace }) {
  const Icon = icons[place.kind],
    info = placeInfo[place.kind];
  return (
    <div className="town-detail" aria-label="场所用途" data-kind={place.kind}>
      <strong style={{ color: info.color }}>
        <Icon size={16} />
        {info.name}
      </strong>
      <small>
        {place.kind === 'pier' ? '起点' : '入口'} {place.at.join(', ')}
      </small>
      <p>{info.purpose}</p>
    </div>
  );
}
