import { useState } from 'react';
import {
  Lock,
  Unlock,
  Check,
  MapPin,
  Paintbrush,
  Play,
  RotateCcw,
  Trash2,
  Undo2,
  LandPlot,
  Eye,
  EyeOff,
} from 'lucide-react';
import { Foldout, Property, ToolButton } from '@owf/ui';
import {
  bridgeAxis,
  builtInName,
  isTownHouse,
  cityWidths,
  defaultCityZone,
  type AssetLibraryStore,
  type PlanDocument,
  type PlanPreview,
  type CityZone,
  type CityPlan,
} from '@owf/client';
import {
  type CityEditor,
  modes,
  styles,
  paving,
  toggleLot,
  layers,
  pinBuilding,
  unpin,
} from './city-edit';
import { uses } from './joint-edit';
import { JointPanel } from './JointPanel';
import { CityShops } from './CityShops';
import { Integer } from './region-controls';
import { TownPlaceList, TownDetail, TownGrade } from './TownLabels';
import { placeKey } from './town-map';
import './city.css';
import './town.css';

const guidance = {
  auto: '按分区自动铺路、划地。若已有手绘路线，会保留这些路线。',
  semi: '先画一条要保留的主路，程序再补上附近的道路。',
  manual: '只修手绘路线。想划地放商铺，请画一圈道路，最后点回起点。',
};
const stylesHelp = {
  grid: '保留原有方格布局，道路整齐交叉。',
  waterfront: '主街沿水岸延伸。没有合适水域时，自动改为顺坡布局。',
  hillside: '道路沿山势转弯，用短巷和步行小径衔接高差。',
  oldtown: '允许更灵活的转弯，形成较紧凑的街巷。',
};
type Props = {
  doc: PlanDocument;
  preview?: PlanPreview;
  editor: CityEditor;
  library?: AssetLibraryStore;
  selection?: number;
  select: (id: number) => void;
  locked: boolean;
};
export function CityLayerButtons({ editor: e }: { editor: CityEditor }) {
  return (
    <div className="city-layers" role="group" aria-label="城市图层">
      {(Object.keys(layers) as (keyof typeof layers)[]).map((key) => (
        <ToolButton
          key={key}
          label={layers[key]}
          icon={e.map.show[key] ? Eye : EyeOff}
          active={e.map.show[key]}
          onClick={() => e.setShow((s) => ({ ...s, [key]: !s[key] }))}
        />
      ))}
      {!!e.display?.city?.places?.length && (
        <ToolButton
          label="地名"
          title="显示或隐藏场所名称和入口标记"
          active={e.map.labels}
          icon={e.map.labels ? Eye : EyeOff}
          onClick={() => e.setLabels(!e.map.labels)}
        />
      )}
    </div>
  );
}
function CityReadout(props: Props) {
  const { doc, editor: e, preview } = props;
  const c = preview?.city;
  const [page, setPage] = useState(0);
  if (!c) return null;
  const applied = e.trial?.preview ? e.plan : doc.city;
  if (!applied) return null;
  const selected = e.selected;
  const jointObject = c.joint?.objects.find((o) => o.lotId === selected?.id);
  const place = c.places?.find(
    (p) => placeKey(p) === e.map.focus.place || (!!selected && p.lotId === selected.id),
  );
  const town =
    applied.zones.length === 1 && applied.zones[0]?.landmarks
      ? doc.regions.find((r) => r.id === applied.zones[0]!.regionId)?.name
      : undefined;
  const omitted = applied.omit ?? [];
  const building = selected && c.buildings.find((b) => b.lotId === selected.id);
  const pinned = applied.pins?.some((p) => p.lotId === selected?.id);
  const asset =
    building &&
    applied.assets.find((a) => a.id === building.assetId && a.version === building.version);
  const samples = applied.assets.filter(isTownHouse);
  const gaps = c.lots.filter(
    (l) =>
      !c.buildings.some((b) => b.lotId === l.id) &&
      !c.joint?.objects.some((o) => o.lotId === l.id && o.state !== 'removed'),
  );
  const index = Math.min(page, Math.max(0, gaps.length - 1));
  const current = gaps[index];
  function locate(i: number) {
    const lot = gaps[i];
    if (!lot) return;
    e.map.select({ lot: lot.id });
    setPage(i);
    e.setShow((v) => ({ ...v, lots: true }));
  }
  return (
    <div className="city-readout">
      <strong>
        {e.trial?.preview ? '试算结果' : e.pending ? '上次生成' : (town ?? '当前方案')} ·{' '}
        {modes[applied.mode]}
      </strong>
      <div
        className="city-summary"
        aria-label="城市统计"
        data-valid={c.valid}
        data-streets={c.streets.length}
        data-lots={c.lots.length}
        data-buildings={c.buildings.length}
      >
        <span>
          道路 <b>{c.streets.length}</b>
        </span>
        <span>
          地块 <b>{c.lots.length}</b>
        </span>
        <span>
          {c.places?.length ? '建筑' : '商铺'} <b>{c.buildings.length}</b>
        </span>
        <span>
          空地 <b>{gaps.length}</b>
        </span>
      </div>
      {e.map.show.streets && !e.map.sketch && <TownGrade streets={c.streets} map={e.map} />}
      {!!samples.length && (
        <div className="town-samples-used" aria-label="内置建筑样板">
          <small>内置样板</small>
          {samples.map((sample) => {
            const locations = c.buildings.filter(
              (b) => b.assetId === sample.id && b.version === sample.version,
            );
            const index = locations.findIndex((b) => b.lotId === selected?.id);
            return (
              <button
                type="button"
                key={sample.id}
                data-sample={sample.id}
                data-count={locations.length}
                disabled={!locations.length}
                aria-pressed={index >= 0}
                title={locations.length ? '依次定位' + sample.name : '该样板本次未能落位'}
                onClick={() => {
                  const b = locations[(index + 1) % locations.length]!;
                  const lot = c.lots.find((l) => l.id === b.lotId)!;
                  e.setShow((v) => ({ ...v, buildings: true, lots: true }));
                  e.map.select({ lot: lot.id });
                  props.select(lot.regionId);
                }}
              >
                {sample.name} <b>{locations.length}</b>
              </button>
            );
          })}
        </div>
      )}
      {!!c.places?.length && (
        <TownPlaceList
          places={c.places}
          map={e.map}
          selectRegion={(id) => {
            e.setLabels(true);
            props.select(id);
          }}
        />
      )}
      {place && <TownDetail place={place} />}
      {!c.valid && (
        <p className="wp-warning" role="alert">
          方案有冲突，修复后再打开三维预览。
        </p>
      )}
      {c.issues.length > 0 && (
        <div className="city-issues" aria-label="规划问题">
          {c.issues.map((item, i) =>
            item.at ? (
              <button
                type="button"
                key={i}
                data-code={item.code}
                onClick={() => e.map.select({ at: item.at! })}
              >
                <MapPin size={14} />
                {item.message} · {item.at.join(', ')}
              </button>
            ) : (
              <p key={i} data-code={item.code}>
                {item.message}
              </p>
            ),
          )}
        </div>
      )}
      {!!c.streets.length && !c.lots.length && c.valid && (
        <p>还没有可划分的地块。请让道路围成一圈，或减小面宽和进深。</p>
      )}
      {selected ? (
        <div className="city-picked" aria-label="地块详情" data-lot={selected.id}>
          <strong>
            {doc.regions.find((r) => r.id === selected.regionId)?.name} · 第{' '}
            {c.lots.indexOf(selected) + 1} 块
          </strong>
          <p>
            占地 {selected.cells.length} 格 · 临街 {selected.frontage.length} 格
          </p>
          {jointObject ? (
            <p>
              {uses[jointObject.use]} ·{' '}
              {jointObject.state === 'removed'
                ? '已拆除'
                : jointObject.level === 'asset'
                  ? '实际素材'
                  : '白模'}
              。请在「联合选址」调整位置、入口和拆除状态。
            </p>
          ) : building ? (
            <p>
              {asset?.name ?? builtInName(building.assetId, building.version) ?? '已放置商铺'}
              {asset && isTownHouse(asset) ? ' · 内置样板' : ''} · 第 {building.version} 版 · 转向{' '}
              {building.rotation}°
              <br />
              入口 {building.entrance.join(', ')} · 接路 {building.path.length} 格
            </p>
          ) : (
            <p>
              {omitted.includes(selected.id) ? '已指定留空。' : selected.reason || '暂无合适商铺。'}
            </p>
          )}
          <div className="town-lot-actions">
            {building && !jointObject && (
              <ToolButton
                icon={pinned ? Unlock : Lock}
                label={pinned ? '取消保留' : '保留这栋'}
                disabled={!!e.pending || (!pinned && (applied.pins?.length ?? 0) >= 512)}
                onClick={() =>
                  e.apply(pinned ? unpin(doc.city!, selected.id) : pinBuilding(doc.city!, building))
                }
              />
            )}
            {!jointObject && (building || omitted.includes(selected.id)) && (
              <ToolButton
                icon={building ? LandPlot : RotateCcw}
                label={building ? '这块留空' : '恢复这块商铺'}
                disabled={
                  !!pinned ||
                  !!e.pending ||
                  (!omitted.includes(selected.id) && omitted.length >= 512)
                }
                onClick={() => e.apply(toggleLot(doc.city!, selected.id))}
              />
            )}
            {jointObject && (
              <ToolButton
                label="查看联合建筑"
                icon={MapPin}
                onClick={() => e.map.select({ object: jointObject.id })}
              />
            )}
            <ToolButton label="取消选择" icon={Undo2} onClick={() => e.map.select({})} />
          </div>
        </div>
      ) : (
        !place && !!c.lots.length && <p>点地图上的地块可查看入口、留空原因或单独移除建筑。</p>
      )}
      {!!current && (
        <div className="city-row">
          <ToolButton label="查看空地" icon={MapPin} onClick={() => locate(index)} />
          {gaps.length > 1 && (
            <button type="button" onClick={() => locate((index + 1) % gaps.length)}>
              下一块空地
            </button>
          )}
          <span>
            {index + 1} / {gaps.length}
          </span>
        </div>
      )}
      {!!omitted.length && (
        <div className="city-row">
          <ToolButton
            label="清除留空标记"
            title="允许重新为这些地块选择商铺"
            icon={RotateCcw}
            disabled={!!e.pending}
            onClick={() => e.apply({ ...doc.city!, omit: [] })}
          />
          <span>{omitted.length} 处</span>
        </div>
      )}
    </div>
  );
}
export function CityPanel(props: Props) {
  const { doc, editor: e, selection, select, library, locked } = props;
  const { plan, change, reading } = e;
  const reserves = doc.regions.filter((r) => r.kind === 'reserve' && r.enabled);
  const active =
    reserves.find((r) => r.id === selection) ??
    reserves.find((r) => r.id === plan.zones[0]?.regionId) ??
    reserves[0];
  const zone = plan.zones.find((z) => z.regionId === active?.id);
  function patch(value: Partial<CityPlan>) {
    change({ ...plan, ...value });
  }
  function editZone(value: Partial<CityZone>) {
    patch({ zones: plan.zones.map((z) => (z === zone ? { ...z, ...value } : z)) });
  }
  const widths = (list: number[]) =>
    list.map((w) => (
      <option key={w} value={w}>
        {w} 格
      </option>
    ));
  const staged = !!e.pending;
  const trial = e.trial?.preview;
  const joint = !!plan.joint;
  const check = !!e.workflow || !!trial || joint;
  const canApply =
    (!check || (!!trial?.city?.valid && !trial.nature?.conflicts.length)) &&
    (!joint || (!!trial?.city?.joint?.selected && !trial.city.joint.approvals.length)) &&
    !e.issue &&
    (staged || !doc.city);
  return (
    <fieldset
      className="wp-inspector city-panel"
      disabled={locked || reading}
      aria-label="城市生成设置"
    >
      <div className="city-apply">
        {(e.workflow || joint) && (
          <ToolButton
            icon={Play}
            label={joint ? '试排街区' : '试算流程'}
            disabled={!!e.issue || (!props.preview && !doc.city)}
            onClick={() => void e.test()}
          />
        )}
        <ToolButton
          label={check ? '应用预览' : '生成城市'}
          icon={check ? Check : Play}
          disabled={!canApply}
          title={e.issue ?? '将当前设置一起应用到规划草稿，可撤销'}
          onClick={() => {
            e.map.select({});
            e.apply(plan);
          }}
        />
        {staged && <ToolButton label="放弃调整" icon={Undo2} onClick={e.discard} />}
        {!staged && doc.city && (
          <ToolButton
            label="移除城市"
            icon={Trash2}
            title="保留城镇预留区，可以撤销"
            onClick={e.remove}
          />
        )}
        {e.testing ? (
          <small>正在试算，草稿还未改变…</small>
        ) : reading ? (
          <small>正在读取商铺…</small>
        ) : e.issue ? (
          <small>{e.issue}</small>
        ) : joint && staged ? (
          <small>
            {!trial
              ? '先试排，核对接路和变化后应用。'
              : trial.city?.joint?.approvals.length
                ? '需先核对待确认的方块。'
                : !canApply
                  ? '有冲突，请查看原因或放弃调整。'
                  : '可应用到独立草稿，整组可撤销。'}
          </small>
        ) : e.workflow && staged ? (
          <small>{trial ? '这是试算结果，应用后可撤销。' : '先试算检查道路与商铺，再应用。'}</small>
        ) : (
          staged && <small>调整尚未应用，生成后可撤销。</small>
        )}
      </div>
      <JointPanel editor={e} regionId={zone?.regionId} locked={locked} />
      <CityReadout {...props} />
      {!!plan.pins?.length && (
        <Foldout label={'保留原位 · ' + plan.pins.length}>
          <p>改路后仍保留原位置和朝向。遇到冲突时，可调整路线或在这里解除保留。</p>
          {plan.pins.map((pin, i) => (
            <div className="city-line" key={pin.lotId}>
              <span>
                {plan.assets.find((a) => a.id === pin.assetId && a.version === pin.version)?.name ??
                  builtInName(pin.assetId, pin.version) ??
                  '保留建筑'}{' '}
                · 第 {pin.version} 版
                <small>
                  原点 {pin.origin.join(', ')} · {pin.rotation}°
                </small>
              </span>
              <ToolButton
                compact
                icon={MapPin}
                label={'定位保留商铺 ' + (i + 1)}
                onClick={() => e.map.select({ lot: pin.lotId, at: [pin.origin[0], pin.origin[2]] })}
              />
              <ToolButton
                compact
                icon={Unlock}
                label={'解除保留 ' + (i + 1)}
                onClick={() => {
                  const next = unpin(plan, pin.lotId);
                  if (e.pending) change(next);
                  else e.apply(next);
                }}
              />
            </div>
          ))}
        </Foldout>
      )}
      {zone && (
        <Foldout label={'布局 · ' + (active?.name ?? '已选分区')}>
          {' '}
          <Property label="街区风格">
            <select
              aria-label="街区风格"
              value={zone.style}
              onChange={(ev) => editZone({ style: ev.target.value as CityZone['style'] })}
            >
              {Object.entries(styles).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </Property>
          <p>{stylesHelp[zone.style]}</p>
          {plan.mode === 'manual' && (
            <div className="town-relink">
              <span>手绘只修已画的路。要同时生成街巷，请切到半自动。</span>
              <button
                type="button"
                disabled={!plan.streets.length}
                onClick={() => patch({ mode: 'semi' })}
              >
                保留手绘并补路
              </button>
            </div>
          )}
          <label className="town-switch">
            <input
              type="checkbox"
              aria-label="沿街设施"
              checked={zone.landmarks ?? false}
              onChange={(ev) => editZone({ landmarks: ev.target.checked })}
            />
            沿街设施
          </label>
          <p>
            {zone.landmarks
              ? '按分区条件加入内置的鱼市、酒馆、观景台或码头。岸线和坡度不合适时会留空。'
              : '关闭后不再加入内置设施。原有商铺绑定保持不变。'}
          </p>
          {!zone.landmarks && !!plan.pins?.some((pin) => builtInName(pin.assetId, pin.version)) && (
            <p className="wp-warning">
              已保留的设施仍会锁定原位。出现冲突时，请从「保留原位」解除。
            </p>
          )}
        </Foldout>
      )}
      <Foldout label="路网生成方式">
        <div className="city-modes" aria-label="下一次生成模式">
          {(Object.keys(modes) as CityPlan['mode'][]).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={plan.mode === mode}
              onClick={() => {
                if (plan.mode !== mode) patch({ mode });
              }}
            >
              {modes[mode]}
            </button>
          ))}
        </div>
        <p>{guidance[plan.mode]}</p>
        <Property label="道路宽度">
          <select
            aria-label="道路宽度"
            value={plan.width}
            onChange={(ev) => patch({ width: Number(ev.target.value) })}
          >
            {widths(cityWidths)}
          </select>
        </Property>
        {!!plan.streets.length && (
          <p>
            手绘路可单独改宽度。桥梁需在分区内画两个东西或南北对齐的点，跨过水面，两岸各留至少 8
            格平直引道。
          </p>
        )}
        {plan.streets.map((s, i) => (
          <div key={s.id} className="city-line" data-street={s.id}>
            <span>
              锁定路 {i + 1}
              <small>{s.points.length} 个点</small>
            </span>
            <select
              disabled={!!s.bridge}
              aria-label={'手绘路宽 ' + (i + 1)}
              value={s.width}
              onChange={(ev) =>
                patch({
                  streets: plan.streets.map((r) =>
                    r === s ? { ...r, width: Number(ev.target.value) } : r,
                  ),
                })
              }
            >
              {widths([1, ...cityWidths])}
            </select>
            <ToolButton
              compact
              icon={Paintbrush}
              label={'重画路线 ' + (i + 1)}
              onClick={() => e.begin(s)}
            />
            <ToolButton
              compact
              icon={Trash2}
              label={'删除路线 ' + (i + 1)}
              onClick={() => patch({ streets: plan.streets.filter((r) => r !== s) })}
            />
            <label className="city-bridge">
              <input
                aria-label={'设为桥梁 ' + (i + 1)}
                type="checkbox"
                checked={s.bridge ?? false}
                disabled={!s.bridge && !bridgeAxis(s.points)}
                onChange={(ev) =>
                  patch({
                    streets: plan.streets.map((r) =>
                      r === s ? { ...r, width: 13, bridge: ev.target.checked } : r,
                    ),
                  })
                }
              />
              设为桥梁
              <small>
                {s.bridge
                  ? '引道 13 格，桥面 11 格，含两侧各 2 格步道'
                  : !bridgeAxis(s.points)
                    ? '仅限两点直线'
                    : '启用后路宽改为 13 格'}
              </small>
            </label>
          </div>
        ))}
      </Foldout>
      <Foldout label={'城镇分区 · ' + plan.zones.length + ' / ' + reserves.length}>
        {!active ? (
          <p>先用「圈选新区」在地图上点画一片城镇预留区。</p>
        ) : (
          <>
            <Property label="当前分区">
              <select
                aria-label="当前分区"
                value={active.id}
                onChange={(ev) => select(Number(ev.target.value))}
              >
                {reserves.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                    {plan.zones.some((z) => z.regionId === r.id) ? '' : ' · 未加入'}
                  </option>
                ))}
              </select>
            </Property>
            <div className="city-row">
              <ToolButton
                label={zone ? '已加入规划' : '加入此分区'}
                icon={Check}
                active={!!zone}
                disabled={plan.joint?.program.some((p) => p.regionId === active.id)}
                title={
                  plan.joint?.program.some((p) => p.regionId === active.id)
                    ? '此区参与联合选址，请先关闭联合选址'
                    : zone
                      ? '从城市规划中移除此区，保留轮廓'
                      : '将该预留区加入城市规划'
                }
                onClick={() =>
                  patch({
                    zones: zone
                      ? plan.zones.filter((z) => z !== zone)
                      : [...plan.zones, defaultCityZone(active.id)],
                  })
                }
              />
            </div>
            {zone && (
              <div key={zone.regionId}>
                <Property label="路面材料">
                  <select
                    aria-label="路面材料"
                    value={zone.paving}
                    onChange={(ev) => editZone({ paving: ev.target.value as CityZone['paving'] })}
                  >
                    {Object.entries(paving).map(([key, name]) => (
                      <option key={key} value={key}>
                        {name}
                      </option>
                    ))}
                  </select>
                </Property>
                {zone.paving === 'town' && (
                  <p>主街用灰黄相间的铺面，邻里路混铺砖块，小径用夯土。</p>
                )}
                <Integer
                  label="道路间距"
                  value={zone.spacing}
                  min={12}
                  max={64}
                  update={(spacing) => editZone({ spacing })}
                />
                <Integer
                  label="临街面宽"
                  value={zone.lotWidth}
                  min={5}
                  max={48}
                  update={(lotWidth) => editZone({ lotWidth })}
                />
                <Integer
                  label="地块进深"
                  value={zone.depth}
                  min={5}
                  max={48}
                  update={(depth) => editZone({ depth })}
                />
                <p>单位为格。间距越小，自动道路越密。面宽和进深决定可容纳的商铺尺寸。</p>
              </div>
            )}
          </>
        )}
      </Foldout>
      <CityShops editor={e} library={library} />
    </fieldset>
  );
}
