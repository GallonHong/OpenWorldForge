import './replacement.css';
import { useEffect, useState, type MouseEvent } from 'react';
import {
  assetUses,
  bindJointAsset,
  cityAssetMeta,
  loadCityAssetMeta,
  saveCityAssetMeta,
  isCityAssetMeta,
  replacementExample,
  replacementCases,
  previewReplacement,
  confirmReplacement,
  applyReplacement,
  type CityPlan,
  type CityPreview,
  type CityEntrance,
  type CityAssetMeta,
  type CityAsset,
  type XYZ,
  type ReplacementPreview,
  type ReplacementCase,
} from '@owf/client';
import './replacement.css';

type Props = {
  city: CityPlan;
  preview?: CityPreview;
  onChange: (next: CityPlan) => void;
  disabled: boolean;
  objectId: string;
};
const uses = {
  market: '市场',
  tavern: '酒馆',
  house: '住宅',
  shop: '商铺',
  school: '学校',
  station: '车站',
  lookout: '观景台',
  unknown: '未指定',
};
const purpose = { customer: '顾客', public: '公共穿行', resident: '住户', freight: '货运' };
const display = (e: unknown) => (e instanceof Error ? e.message : String(e));
const idOf = (asset: CityAsset) => asset.id + '@' + asset.version;
const sample = replacementExample('split');
const sealed = replacementExample('sealed');
export function ReplacementReview(props: Props) {
  const { city, objectId } = props;
  const program = city.joint?.program.find((p) => p.id === objectId);
  if (!program) return null;
  return (
    <details className="joint-asset-review">
      <summary>替换素材与入口</summary>
      <Binding {...props} key={[objectId, program.assetId, program.version].join(':')} />
      <details>
        <summary>练习双门替换</summary>
        <Trial />
      </details>
    </details>
  );
}
function Binding({ city, objectId, onChange, disabled, preview }: Props) {
  const program = city.joint!.program.find((p) => p.id === objectId)!;
  const [selected, select] = useState(
    program.assetId ? program.assetId + '@' + program.version : '',
  );
  const [local, setLocal] = useState<CityAssetMeta>();
  const [message, say] = useState('');
  const [index, setIndex] = useState(0);
  const asset =
    selected === 'sealed'
      ? sealed.asset
      : selected === 'sample'
        ? sample.asset
        : city.assets.find((a) => idOf(a) === selected);
  const saved = city.joint?.assets?.find(
    (m) => m.assetId === asset?.id && m.version === asset?.version,
  );
  const used = city.joint!.program.filter(
    (p) => asset && p.assetId === asset.id && p.version === asset.version && p.id !== objectId,
  );
  const target = preview?.joint?.objects.find((o) => o.id === objectId);
  useEffect(() => {
    let active = true;
    setLocal(undefined);
    setIndex(0);
    say('');
    if (!asset) return;
    if (saved) setLocal(structuredClone(saved));
    else if (selected === 'sample') setLocal(structuredClone(sample.meta));
    else if (selected === 'sealed') setLocal(structuredClone(sealed.meta));
    else
      void loadCityAssetMeta(asset)
        .then((m) => {
          if (active) setLocal(m);
        })
        .catch((e) => {
          if (!active) return;
          say(display(e));
          try {
            setLocal(cityAssetMeta(asset));
          } catch (reason) {
            say(display(reason));
          }
        });
    return () => {
      active = false;
    };
  }, [asset, saved, selected]);
  const meta =
    asset &&
    local?.assetId === asset.id &&
    local.version === asset.version &&
    local.digest === asset.digest
      ? local
      : undefined;
  const door = meta?.entrances[index];
  const valid = !!asset && isCityAssetMeta(meta, asset);
  const update = (edit: Partial<CityEntrance>) => {
    if (!meta || !door) return;
    const next = { ...door, ...edit };
    if (next.streetId === '') delete next.streetId;
    setLocal({ ...meta, entrances: meta.entrances.map((d, i) => (i === index ? next : d)) });
    say('');
  };
  function apply() {
    if (!asset || !meta || disabled) return;
    try {
      const next = bindJointAsset(city, objectId, asset, meta);
      onChange(next);
      say('已放入草稿，需重新生成并检查每个入口。');
    } catch (e) {
      say(display(e));
    }
  }
  return (
    <fieldset disabled={disabled || program.locked || program.state === 'removed'}>
      <legend>
        {objectId} · {uses[program.use]}
        {target ? ' · ' + (target.level === 'asset' ? '已绑定' : target.level + ' 白模') : ''}
      </legend>
      <label>
        选用版本
        <select aria-label="替换素材版本" value={selected} onChange={(e) => select(e.target.value)}>
          <option value="">请选择已添加的素材</option>
          {city.assets.map((a) => (
            <option key={idOf(a)} value={idOf(a)}>
              {a.name} v{a.version}
            </option>
          ))}
          <option value="sample">载入双门鱼市样板</option>
          <option value="sealed">载入缺门鱼市样板</option>
        </select>
      </label>
      {!city.assets.length && <small>可先从「商铺」添加已确认入口的蓝图。</small>}
      {asset && meta && door && (
        <>
          <small>尺寸 {asset.size.join(' × ')} · 门槛用蓝图内脚下方块坐标，起点为 0。</small>
          <div>
            <label>
              用途
              <select
                value={meta.use}
                onChange={(e) => setLocal({ ...meta, use: e.target.value as CityAssetMeta['use'] })}
              >
                {assetUses.map((use) => (
                  <option key={use} value={use}>
                    {uses[use]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              入口
              <select value={index} onChange={(e) => setIndex(Number(e.target.value))}>
                {meta.entrances.map((d, i) => (
                  <option key={i} value={i}>
                    {d.id} · {purpose[d.purpose]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div>
            <label>
              编号
              <input
                maxLength={64}
                value={door.id}
                onChange={(e) => update({ id: e.target.value })}
              />
            </label>
            <label>
              通行
              <select
                value={door.purpose}
                onChange={(e) => update({ purpose: e.target.value as CityEntrance['purpose'] })}
              >
                {Object.entries(purpose).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div>
            {door.local.map((n, i) => (
              <label key={i}>
                {'XYZ'[i]}
                <input
                  type="number"
                  aria-label={'门槛 ' + 'XYZ'[i]}
                  min={0}
                  max={asset.size[i]! - 1}
                  value={Number.isFinite(n) ? n : ''}
                  onChange={(e) => {
                    const local: XYZ = [...door.local];
                    local[i] = e.currentTarget.valueAsNumber;
                    update({ local });
                  }}
                />
              </label>
            ))}
          </div>
          <div>
            <label>
              朝向
              <select
                value={door.face}
                onChange={(e) => update({ face: e.target.value as CityEntrance['face'] })}
              >
                {['-X', '+X', '-Z', '+Z'].map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </label>
            <label>
              宽
              <input
                type="number"
                min={1}
                max={8}
                value={Number.isFinite(door.width) ? door.width : ''}
                onChange={(e) => update({ width: e.currentTarget.valueAsNumber })}
              />
            </label>
            <label>
              高
              <input
                type="number"
                min={2}
                max={8}
                value={Number.isFinite(door.height) ? door.height : ''}
                onChange={(e) => update({ height: e.currentTarget.valueAsNumber })}
              />
            </label>
          </div>
          <label>
            目标街段
            <input
              placeholder="未指定"
              maxLength={64}
              value={door.streetId ?? ''}
              onChange={(e) => update({ streetId: e.target.value })}
            />
          </label>
          <div>
            <button
              type="button"
              disabled={meta.entrances.length >= 8}
              onClick={() => {
                const name = Array.from({ length: 9 }, (_, i) => 'door-' + (i + 1)).find(
                  (n) => !meta.entrances.some((d) => d.id === n),
                )!;
                setLocal({ ...meta, entrances: [...meta.entrances, { ...door, id: name }] });
                setIndex(meta.entrances.length);
              }}
            >
              新增入口
            </button>
            <button
              type="button"
              disabled={meta.entrances.length === 1}
              onClick={() => {
                setLocal({ ...meta, entrances: meta.entrances.filter((_, i) => i !== index) });
                setIndex(0);
              }}
            >
              移除此门
            </button>
          </div>
          {!valid && (
            <small>
              检查门槛是否在外沿、朝外且有支撑。门位不能重叠，编号和街段请用字母、数字、短横线或下划线。
            </small>
          )}
          {used.length > 0 && (
            <small>同版入口还会影响 {used.map((p) => p.id).join('、')}，需一同复核。</small>
          )}
          <div>
            <button
              type="button"
              disabled={!valid}
              onClick={() =>
                void saveCityAssetMeta(asset, meta)
                  .then(() => say('已在本机记住此版本的入口。'))
                  .catch((e) => say(display(e)))
              }
            >
              记住入口
            </button>
            <button type="button" disabled={!valid} onClick={apply}>
              绑定到当前建筑
            </button>
          </div>
        </>
      )}
      {message && <small role="status">{message}</small>}
    </fieldset>
  );
}
function Trial() {
  const [variant, choose] = useState<ReplacementCase>('split');
  const [preview, show] = useState<ReplacementPreview>();
  const [message, say] = useState('');
  useEffect(() => {
    let active = true;
    show(undefined);
    say('');
    void previewReplacement(replacementExample(variant))
      .then((p) => {
        if (active) show(p);
      })
      .catch((e) => {
        if (active) say(display(e));
      });
    return () => {
      active = false;
    };
  }, [variant]);
  function accept(e: MouseEvent<HTMLButtonElement>) {
    if (!preview) return;
    try {
      const permission =
        preview.status === 'confirm' ? confirmReplacement(preview, e.nativeEvent) : undefined;
      void applyReplacement(replacementExample(variant), preview, permission)
        .then((result) => say('已生成练习副本，共 ' + result.blocks.length + ' 格。'))
        .catch((error) => say(display(error)));
    } catch (error) {
      say(display(error));
    }
  }
  return (
    <div className="replacement-trial">
      <small>仅演练固定剖面，不写入草稿或授权实际施工。</small>
      <label>
        场景
        <select
          value={variant}
          onChange={(e) => {
            show(undefined);
            choose(e.target.value as ReplacementCase);
          }}
        >
          {Object.entries(replacementCases).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      {preview && (
        <>
          {preview.paths.map((p) => (
            <small key={p.entranceId}>
              {p.entranceId === 'lower' ? '下门 → 下街' : '上门 → 上街'} · 脚下高度{' '}
              {p.path.map((x) => x[1]).join(' → ')}
            </small>
          ))}
          {preview.issues.map((i, n) => (
            <small key={n}>
              {i.message} {i.at?.join(', ')}
            </small>
          ))}
          {preview.affected.length > 1 && (
            <small>
              共享平台需一起复核 ·{' '}
              {preview.affected.map((id) => (id === 'market' ? '鱼市' : '酒馆')).join('、')}
            </small>
          )}
          <small>
            实例变动 {preview.diff.length} 格 · 素材内部修改 {preview.interior.length} 格
          </small>
          {preview.interior.map((c) => (
            <small key={c.at.join(',')}>
              {c.at.join(', ')} · {c.before ?? '空气'} → {c.after ?? '空气'}
            </small>
          ))}
          {preview.status !== 'blocked' && (
            <button type="button" disabled={!!message} onClick={accept}>
              {preview.status === 'confirm' ? '仅确认样板中的拆墙' : '生成练习副本'}
            </button>
          )}
        </>
      )}
      {message && <small role="status">{message}</small>}
    </div>
  );
}
