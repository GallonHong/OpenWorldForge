import { useEffect, useRef, useState } from 'react';
import { Check, MapPin, Lock, Unlock, Undo2 } from 'lucide-react';
import { Property, ToolButton } from '@owf/ui';
import type {
  JointReview,
  JointFace,
  JointRequest,
  JointRelation,
  JointSpec,
  JointObject,
  XYZ,
} from '@owf/client';
import {
  uses,
  faces,
  purposes,
  relationNames,
  effects,
  routeNames,
  prepareJoint,
  refreshJoint,
  updateJointRequest,
} from './joint-edit';
import type { CityEditor } from './city-edit';
import { ReplacementReview } from './joint-assets/ReplacementReview';
import { Integer } from './region-controls';
import './joint.css';

function Alternatives({ review, editor: e }: { review: JointReview; editor: CityEditor }) {
  const best = review.alternatives.find((a) => a.id === review.selected);
  return (
    <div className="joint-comparison" data-digest={review.digest} data-strategy={best?.strategy}>
      <strong>
        {best ? (e.plan.joint?.selected ? '指定方案 · ' : '推荐 · ') + best.label : '暂无可用方案'}
      </strong>
      {best && (
        <div className="joint-totals">
          <span>
            可达 <b>{best.metrics.reachable}</b>
          </span>
          <span>
            未通 <b>{best.metrics.unreachable}</b>
          </span>
          <span>
            未知 <b>{best.metrics.unknown}</b>
          </span>
          <span>
            挖填 <b>{best.metrics.earthwork}</b>
          </span>
        </div>
      )}
      <details open={!best || undefined}>
        <summary>比较 {review.alternatives.length} 种选址</summary>
        <small>行程和人流为规划估算。先核对通行和保护，再比较街面与土方。</small>
        {review.alternatives.map((a) => {
          const m = a.metrics;
          return (
            <article key={a.id} data-alternative={a.strategy} data-valid={a.valid}>
              <b>{a.label}</b> · {a.valid ? '评分 ' + a.score : '未通过'}
              <div>
                可达 {m.reachable} · 未通 {m.unreachable} · 未知 {m.unknown}
              </div>
              <div>
                经过店面 {m.frontages} 人次 · 经广场 {m.plazaTrips} 人次 · 捷径 {m.shortcuts} 条
              </div>
              <div>
                步行 {m.walk} 格 · 绕行 {m.detour} 格 · 爬升 {m.climb} 格 · 连续陡阶 {m.steepSteps}{' '}
                级
              </div>
              <div>
                公共穿行 {m.throughTrips} 人次 · 室内 {m.indoorTrips} · 室外{' '}
                {m.throughTrips - m.indoorTrips}
              </div>
              <div>
                送货 {m.freightTrips} 趟 · 未接通 {m.freightUnserved} 趟 · 与行人交叉{' '}
                {m.freightCrossings} 格
              </div>
              <div>
                挖填 {m.earthwork} · 保护区变化 {m.protectedChanges} · 外围变化 {m.unrelatedChanges}
              </div>
              {a.reasons.map((reason, i) => (
                <small className={a.valid ? '' : 'joint-alert'} key={i}>
                  {reason}
                </small>
              ))}
              {a.valid && a !== best && (
                <button
                  type="button"
                  onClick={() =>
                    void e.test({
                      ...e.plan,
                      joint: {
                        ...e.plan.joint!,
                        selected: { strategy: a.strategy, digest: review.digest },
                      },
                    })
                  }
                >
                  试排 · {a.label}
                </button>
              )}
            </article>
          );
        })}
        {e.plan.joint?.selected && (
          <button
            type="button"
            onClick={() => {
              const { selected: _, ...spec } = e.plan.joint!;
              void e.test({ ...e.plan, joint: spec });
            }}
          >
            重新推荐
          </button>
        )}
      </details>
    </div>
  );
}

function Connections({
  spec,
  target,
  object,
  review,
  update,
  locate,
}: {
  spec: JointSpec;
  target: JointRequest;
  object?: JointObject;
  review?: JointReview;
  update: (s: JointSpec) => void;
  locate: (at: XYZ) => void;
}) {
  const [kind, setKind] = useState<JointRelation['kind']>('outdoor');
  const [required, setRequired] = useState(true),
    [side, setSide] = useState<JointFace | ''>(''),
    [entrance, setEntrance] = useState('');
  const relations = spec.relations ?? [],
    current = relations.filter((r) => r.objectId === target.id);
  const doors = object?.doors.filter((d) => d.purpose === 'freight') ?? [];
  const freight = kind === 'freightOutside';
  const chosen = freight ? doors.find((d) => d.id === entrance) : undefined;
  function add() {
    let id = 'link-1';
    for (let i = 2; relations.some((r) => r.id === id); i++) id = 'link-' + i;
    const r: JointRelation = {
      id,
      objectId: target.id,
      kind,
      required,
      ...(freight && side && { side }),
      ...(chosen && { entranceId: chosen.id }),
    };
    update({ ...spec, relations: [...relations, r] });
  }
  return (
    <details>
      <summary>接路要求 · {current.length}</summary>
      {current.map((r) => {
        const result = review?.relations.find((s) => s.id === r.id);
        return (
          <article key={r.id} data-relation={r.kind} data-status={result?.status}>
            <b>{relationNames[r.kind]}</b> · {r.required ? '必须' : '优先'}{' '}
            {r.side && ' · ' + faces[r.side] + '侧'} {r.entranceId}
            <small className={result && result.status !== 'met' ? 'joint-alert' : ''}>
              {result
                ? { met: '达成', unknown: '资料不足', conflict: '冲突' }[result.status] +
                  ' · ' +
                  result.message
                : '待试排'}
            </small>
            {result?.at && (
              <button type="button" onClick={() => locate(result.at!)}>
                定位 {result.at.join(', ')}
              </button>
            )}
            <button
              type="button"
              disabled={target.locked}
              onClick={() => update({ ...spec, relations: relations.filter((v) => v !== r) })}
            >
              移除要求
            </button>
          </article>
        );
      })}
      <fieldset disabled={target.locked}>
        <Property label="新增要求">
          <select
            aria-label="新增接路要求"
            value={kind}
            onChange={(ev) => setKind(ev.target.value as JointRelation['kind'])}
          >
            {Object.entries(relationNames).map(([k, v]) => (
              <option value={k} key={k}>
                {v}
              </option>
            ))}
          </select>
        </Property>
        {freight && (
          <>
            <Property label="货运入口">
              <select
                aria-label="货运入口"
                value={chosen?.id ?? ''}
                onChange={(ev) => setEntrance(ev.target.value)}
              >
                <option value="">全部货运门</option>
                {doors.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.id} · Y {d.at[1]}
                  </option>
                ))}
              </select>
            </Property>
            <Property label="广场外侧">
              <select
                aria-label="广场外侧"
                value={side}
                onChange={(ev) => setSide(ev.target.value as JointFace)}
              >
                <option value="">自动</option>
                {Object.entries(faces).map(([k, v]) => (
                  <option value={k} key={k}>
                    {v}侧
                  </option>
                ))}
              </select>
            </Property>
            {object && !doors.length && (
              <small className="joint-alert">当前没有货运门，需更换素材或复核入口用途。</small>
            )}
          </>
        )}
        <div className="joint-row">
          <label>
            <input
              type="checkbox"
              checked={required}
              onChange={(ev) => setRequired(ev.target.checked)}
            />{' '}
            必须满足
          </label>
          <button
            type="button"
            disabled={
              relations.length >= 64 ||
              current.some((r) => r.kind === kind && r.entranceId === chosen?.id)
            }
            onClick={add}
          >
            加入要求
          </button>
        </div>
      </fieldset>
    </details>
  );
}

function Impacts({ review, editor: e }: { review: JointReview; editor: CityEditor }) {
  const [page, select] = useState(0);
  const detail = review.changes.slice(page * 20, page * 20 + 20);
  const names = new Map(review.objects.map((o) => [o.id, uses[o.use]]));
  const spec = e.plan.joint!;
  function locate([x, , z]: XYZ) {
    e.map.select({ ...e.map.focus, at: [x, z] });
  }
  return (
    <>
      {review.approvals.map((a) => {
        const cells = new Set(a.cells.map((c) => c.join())),
          delta = new Map(
            review.changes.filter((d) => cells.has(d.at.join())).map((d) => [d.at.join(), d]),
          );
        return (
          <details key={a.id + a.digest} className="joint-approval" open>
            <summary>
              待确认 · {names.get(a.id) ?? a.id} · {a.cells.length} 格
            </summary>
            <small>{a.reason}。仅本次实例和以下差异有效，原素材不变。</small>
            <div className="joint-delta">
              {a.cells.map((p, i) => {
                const d = delta.get(p.join());
                return (
                  <button key={i} type="button" onClick={() => locate(p)}>
                    {p.join(', ')} · {d ? d.before + ' → ' + d.after : '需复核改动'}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              disabled={!a.cells.length || delta.size !== cells.size}
              onClick={() => {
                const approvals = [
                  ...(spec.approvals ?? []).filter((r) => r.id !== a.id),
                  { id: a.id, digest: a.digest },
                ];
                void e.test({ ...e.plan, joint: { ...spec, approvals } });
              }}
            >
              确认这些改动并复核
            </button>
          </details>
        );
      })}
      <details>
        <summary>
          联动范围 · {review.affected.length} 项 / {review.changes.length} 格
        </summary>
        {review.affected.map((i, n) => (
          <button
            key={n}
            type="button"
            className="joint-effect"
            data-effect={i.effect}
            onClick={() => locate(i.bounds[0])}
          >
            {effects[i.effect]} · {names.get(i.id) ?? i.id} ·{' '}
            {i.bounds.map((a) => a.join(',')).join(' 至 ')}
          </button>
        ))}
        <div className="joint-delta">
          {detail.map((d, i) => (
            <button key={i} type="button" onClick={() => locate(d.at)}>
              {d.at.join(', ')} · {d.before} → {d.after}
            </button>
          ))}
        </div>
        {review.changes.length > 20 && (
          <div className="joint-row">
            <button type="button" disabled={!page} onClick={() => select(page - 1)}>
              上页
            </button>
            {page + 1}/{Math.ceil(review.changes.length / 20)}
            <button
              type="button"
              disabled={(page + 1) * 20 >= review.changes.length}
              onClick={() => select(page + 1)}
            >
              下页
            </button>
          </div>
        )}
      </details>
    </>
  );
}

function Routes({ review, editor: e }: { review: JointReview; editor: CityEditor }) {
  const [kind, setKind] = useState('all');
  const shown = review.routes.filter((r) => kind === 'all' || kind === r.kind);
  const journey = review.routes.find((r) => r.id === e.map.focus.journey);
  return (
    <details className="joint-routes">
      <summary>通行复核 · {review.routes.length} 条路线</summary>
      <small>
        选择路线在地图上高亮。比较穿楼、关闭穿楼与拆楼后两端是否一致。没有数据的走法尚未证实。
      </small>
      <select aria-label="筛选通行路线" value={kind} onChange={(ev) => setKind(ev.target.value)}>
        <option value="all">所有走法</option>
        {Object.entries(routeNames).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      <div className="joint-route-list">
        {shown.map((r) => (
          <button
            type="button"
            key={r.id}
            data-journey={r.kind}
            aria-pressed={r === journey}
            onClick={() =>
              e.map.select({ ...e.map.focus, journey: r === journey ? undefined : r.id })
            }
          >
            <b>{routeNames[r.kind]}</b> · {r.path.length - 1} 步 · 上升 {r.climb} 格 · 预计{' '}
            {r.demand}
            {r.kind === 'freight' ? ' 趟' : ' 人次'}
            {r.doorId && ' · ' + r.doorId}
            <small>
              {r.path[0]?.join(', ')} → {r.path.at(-1)?.join(', ')}
            </small>
          </button>
        ))}
      </div>
      {!shown.length && <small>本次未返回这类路线。</small>}
    </details>
  );
}

function KeepArea({ editor: e }: { editor: CityEditor }) {
  const spec = e.plan.joint!,
    boxes = spec.protected ?? [];
  const [start, setStart] = useState<[number, number]>([0, 0]),
    [end, setEnd] = useState<[number, number]>([0, 0]);
  const x0 = Math.min(start[0], end[0]),
    z0 = Math.min(start[1], end[1]),
    x1 = Math.max(start[0], end[0]),
    z1 = Math.max(start[1], end[1]);
  return (
    <details>
      <summary>保护范围 · {boxes.length} 处</summary>
      <small>
        填入地图上两角的 X、Z，整列留给现有内容，试排时道路和建筑都要避开。手绘路始终保留。
      </small>
      {boxes.map(([a, b], i) => (
        <div className="joint-row" key={i}>
          <button type="button" onClick={() => e.map.select({ at: [a[0], a[2]] })}>
            {a[0]}, {a[2]} 至 {b[0]}, {b[2]}
          </button>
          <button
            type="button"
            onClick={() =>
              e.change({
                ...e.plan,
                joint: { ...spec, protected: boxes.filter((_, n) => n !== i) },
              })
            }
          >
            移除范围
          </button>
        </div>
      ))}
      <Integer
        label="起点 X"
        min={-64}
        max={63}
        value={start[0]}
        update={(x) => setStart([x, start[1]])}
      />
      <Integer
        label="起点 Z"
        min={-64}
        max={63}
        value={start[1]}
        update={(z) => setStart([start[0], z])}
      />
      <Integer
        label="终点 X"
        min={-64}
        max={63}
        value={end[0]}
        update={(x) => setEnd([x, end[1]])}
      />
      <Integer
        label="终点 Z"
        min={-64}
        max={63}
        value={end[1]}
        update={(z) => setEnd([end[0], z])}
      />
      <button
        type="button"
        disabled={boxes.length >= 64}
        onClick={() =>
          e.change({
            ...e.plan,
            joint: {
              ...spec,
              protected: [
                ...boxes,
                [
                  [x0, -2048, z0],
                  [x1, 2048, z1],
                ],
              ],
            },
          })
        }
      >
        保护这 {(x1 - x0 + 1) * (z1 - z0 + 1)} 列
      </button>
    </details>
  );
}
type Props = { editor: CityEditor; regionId?: number; locked: boolean };
export function JointPanel({ editor: e, regionId, locked }: Props) {
  const { plan } = e,
    spec = plan.joint;
  const preview = !e.pending || e.trial?.preview ? e.display?.city : undefined;
  const review = preview?.joint,
    focus = e.map.focus;
  const target =
    spec?.program.find((p) => p.id === focus.object) ??
    spec?.program.find((p) => p.id === review?.objects.find((o) => o.lotId === focus.lot)?.id) ??
    spec?.program[0];
  const obj = review?.objects.find((o) => o.id === target?.id);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus.object || focus.door) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [focus.object, focus.door]);
  function update(joint: JointSpec) {
    e.change({ ...plan, joint });
  }
  function patch(v: Partial<JointRequest>) {
    if (spec && target) update(updateJointRequest(spec, target.id, v));
  }
  function select(id: string, at?: XYZ, door?: string) {
    e.map.select({ object: id, door, at: at && [at[0], at[2]] });
  }
  function off() {
    const { joint: _, ...rest } = plan;
    e.change(rest);
  }
  const anchor = target?.anchor ?? (obj ? ([obj.origin[0], obj.origin[2]] as const) : undefined);
  return (
    <section className="joint-panel" aria-label="联合选址">
      <div className="joint-heading">
        <label>
          <input
            aria-label="启用联合选址"
            type="checkbox"
            disabled={!plan.zones.length}
            checked={!!spec}
            onChange={(ev) => (ev.target.checked ? e.change(prepareJoint(plan, regionId)) : off())}
          />{' '}
          联合选址
        </label>
        {spec && (
          <span>
            {spec.program.length} 栋 · {review?.selected ? '已试排' : '待核对'}
          </span>
        )}
      </div>
      {!spec && <small>把重要建筑和街道一起试排。没有合适素材时可先搭白模。</small>}
      {spec && target && (
        <>
          {spec.local && (
            <div data-local-edit={spec.local.focus}>
              <small>
                局部返工 · {uses[spec.program.find((p) => p.id === spec.local!.focus)!.use]}
                。核对与上次方案相连的街道、入口和保护范围。
              </small>
              <button type="button" onClick={() => void e.test(refreshJoint(plan))}>
                重新试排全区
              </button>
            </div>
          )}
          {review && <Alternatives review={review} editor={e} />}
          {e.trial?.error && (
            <p className="wp-warning" role="alert">
              {e.trial.error}
            </p>
          )}
          {review && <Impacts key={review.digest + review.selected} review={review} editor={e} />}
          {review && <Routes review={review} editor={e} />}
          <KeepArea editor={e} />
          <div className="joint-card" ref={ref} data-joint-object={target.id}>
            <Property label="查看建筑">
              <select
                aria-label="联合选址建筑"
                value={target.id}
                onChange={(ev) => select(ev.target.value)}
              >
                {spec.program.map((p, i) => (
                  <option value={p.id} key={p.id}>
                    {i + 1} · {uses[p.use]}
                    {p.locked ? ' · 已固定' : ''}
                    {p.state === 'removed' ? ' · 已拆除' : ''}
                  </option>
                ))}
              </select>
            </Property>
            {obj && (
              <>
                <strong>
                  {obj.level === 'asset'
                    ? (plan.assets.find((a) => a.id === obj.assetId && a.version === obj.version)
                        ?.name ?? '已绑定素材') +
                      ' · 第 ' +
                      obj.version +
                      ' 版'
                    : obj.level === 'L2'
                      ? '分层白模'
                      : '体量白模'}{' '}
                  · {obj.rotation}°
                </strong>
                <small>
                  原点 {obj.origin.join(', ')} · 支撑 {obj.support.length} 格 · 接路{' '}
                  {obj.approach.length} 格
                </small>
                {obj.doors.map((d) => (
                  <button
                    type="button"
                    key={d.id}
                    data-joint-door={d.id}
                    aria-pressed={focus.door === d.id}
                    onClick={() => select(obj.id, d.at, d.id)}
                  >
                    <MapPin size={12} />
                    {purposes[d.purpose]} · {d.at.join(', ')} · 朝{faces[d.face]}
                    <small>
                      {obj.state === 'removed'
                        ? '原门位，建筑已拆除'
                        : d.reserved
                          ? '预留门位，尚未通行'
                          : d.streetId
                            ? '接 ' + d.streetId + ' · ' + d.path.length + ' 格'
                            : '未接街道'}{' '}
                      · 宽 {d.width} 高 {d.height}
                    </small>
                  </button>
                ))}
              </>
            )}
            {!obj && <small>试排后可检查入口、支撑和接路。</small>}
            <div className="joint-row">
              <ToolButton
                icon={target.locked ? Unlock : Lock}
                label={target.locked ? '解除位置固定' : '固定位置'}
                disabled={!anchor && !target.locked}
                onClick={() =>
                  patch(
                    target.locked
                      ? { locked: false }
                      : { locked: true, anchor: [anchor![0], anchor![1]] },
                  )
                }
              />
              {target.assetId && (
                <ToolButton
                  icon={Undo2}
                  label="恢复白模"
                  disabled={target.locked}
                  onClick={() => {
                    const next = updateJointRequest(spec, target.id, { assetId: undefined });
                    if (next.assets)
                      next.assets = next.assets.filter((a) =>
                        next.program.some(
                          (p) => p.assetId === a.assetId && p.version === a.version,
                        ),
                      );
                    update(next);
                  }}
                />
              )}
            </div>
            <fieldset disabled={target.locked}>
              <Property label="建筑用途">
                <select
                  aria-label="建筑用途"
                  value={target.use}
                  onChange={(ev) => patch({ use: ev.target.value as JointRequest['use'] })}
                >
                  {Object.entries(uses).map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </Property>
              <Property label="正门朝向">
                <select
                  aria-label="正门朝向"
                  value={target.facing ?? ''}
                  onChange={(ev) => patch({ facing: (ev.target.value as JointFace) || undefined })}
                >
                  <option value="">自动选向</option>
                  {Object.entries(faces).map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </Property>
              <Property label="建筑状态">
                <select
                  aria-label="建筑状态"
                  value={target.state ?? 'open'}
                  onChange={(ev) => patch({ state: ev.target.value as JointRequest['state'] })}
                >
                  <option value="open">正常开放</option>
                  <option value="closed">关闭穿楼</option>
                  <option value="removed">拆除建筑</option>
                </select>
              </Property>
              {anchor && (
                <details>
                  <summary>指定位置</summary>
                  <Integer
                    label="建筑 X"
                    min={-64}
                    max={63}
                    value={anchor[0]}
                    update={(x) => patch({ anchor: [x, anchor[1]] })}
                  />
                  <Integer
                    label="建筑 Z"
                    min={-64}
                    max={63}
                    value={anchor[1]}
                    update={(z) => patch({ anchor: [anchor[0], z] })}
                  />
                  {target.anchor && (
                    <button type="button" onClick={() => patch({ anchor: undefined })}>
                      恢复自动选址
                    </button>
                  )}
                </details>
              )}
            </fieldset>
            <Connections
              key={target.id}
              target={target}
              spec={spec}
              object={obj}
              update={update}
              review={review}
              locate={(p) => select(target.id, p)}
            />
            <ReplacementReview
              objectId={target.id}
              city={plan}
              preview={preview}
              disabled={locked}
              onChange={e.change}
            />
          </div>
          {regionId !== undefined &&
            plan.zones.some((z) => z.regionId === regionId) &&
            !spec.program.some((p) => p.regionId === regionId) && (
              <ToolButton
                icon={Check}
                label="为当前分区添加建筑"
                disabled={spec.program.length > 20}
                onClick={() => e.change(prepareJoint(plan, regionId))}
              />
            )}
        </>
      )}
    </section>
  );
}
