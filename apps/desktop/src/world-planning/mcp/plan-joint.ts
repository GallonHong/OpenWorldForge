import type { JointFace, JointRelation, JointReview, PlanDocument, PlanPreview } from '@owf/client';
import type { FrameArgs } from './plan-frames';
export type JointArgs = FrameArgs & {
  objectId?: string;
  regionId?: number;
  facing?: string;
  anchorX?: number;
  anchorZ?: number;
  state?: string;
  relation?: string;
  required?: boolean;
  entranceId?: string;
  side?: string;
  alternativeId?: string;
  digest?: string;
  requestId?: string;
};
const faces: Record<string, JointFace> = { north: '-Z', south: '+Z', west: '-X', east: '+X' };
function face(name: string) {
  if (!Object.hasOwn(faces, name)) throw Error('方向只能是 north、east、south、west');
  return faces[name]!;
}
export function reviseJoint(
  name: string,
  args: JointArgs,
  next: PlanDocument,
  map: PlanPreview,
  selected?: number,
) {
  const spec = next.city?.joint,
    review = map.city?.joint;
  if (!spec || !review) throw Error('请先在城市生成启用联合选址并生成预览');
  if (name === 'plan_choose') {
    if (selected !== undefined) throw Error('切换整组方案需要全窗授权');
    const a = review.alternatives.find((a) => a.id === args.alternativeId && a.valid);
    if (!a || review.digest !== args.digest)
      throw Error('方案已过期或无法使用，请按最新排名重新选择');
    if (spec.local) throw Error('局部返工需保留原路网，请由玩家切回全区试排');
    if (spec.selected?.strategy === a.strategy && spec.selected.digest === review.digest) return;
    delete spec.approvals;
    spec.selected = { digest: review.digest, strategy: a.strategy };
    return;
  }
  const target = spec.program.find((o) => o.id === args.objectId && o.regionId === args.regionId);
  const obj = review.objects.find((o) => o.id === args.objectId && o.regionId === args.regionId);
  if (!target || !obj) throw Error('当前候选没有该分区中的建筑，请重新取景');
  if (target.locked || obj.locked || next.nature?.locks.includes(target.regionId))
    throw Error('该建筑或所在分区已锁定');
  if (name === 'plan_adjust') {
    if (![args.facing, args.state, args.anchorX, args.anchorZ].some((v) => v !== undefined))
      throw Error('请提供朝向、通行状态或锚点');
    if (args.facing !== undefined) target.facing = face(args.facing);
    if (args.state !== undefined) {
      if (args.state !== 'open' && args.state !== 'closed' && args.state !== 'removed')
        throw Error('未知通行状态');
      if ((target.state ?? 'open') !== args.state) target.state = args.state;
    }
    if (args.anchorX !== undefined || args.anchorZ !== undefined) {
      if (args.anchorX === undefined || args.anchorZ === undefined)
        throw Error('请同时提供 anchorX 和 anchorZ');
      target.anchor = [args.anchorX, args.anchorZ];
    }
  } else {
    if (
      !['lowerPier', 'upperStreet', 'outdoor', 'freightOutside', 'facePlaza'].includes(
        args.relation ?? '',
      ) ||
      typeof args.required !== 'boolean'
    )
      throw Error('请提供已开放的关系与 required');
    if ((args.side || args.entranceId) && args.relation !== 'freightOutside')
      throw Error('仅货运绕行可指定外接方向或入口');
    if (
      args.entranceId &&
      !obj.doors.some((d) => d.purpose === 'freight' && d.id === args.entranceId)
    )
      throw Error('此建筑没有对应的货运门，请核对入口用途或改换素材');
    const all = (spec.relations ??= []),
      kind = args.relation as JointRelation['kind'];
    const existing = all.find(
      (r) =>
        r.objectId === target.id &&
        r.kind === kind &&
        ('entranceId' in r ? r.entranceId : undefined) === args.entranceId,
    );
    if (existing?.required && !args.required) throw Error('已要求的连接只能由玩家放宽');
    let id = existing?.id ?? 'mcp-' + all.length;
    for (let i = 0; !existing && all.some((r) => r.id === id); i++) id = 'mcp-' + i;
    const relation: JointRelation = {
      id,
      kind,
      objectId: target.id,
      required: args.required,
      ...(args.entranceId && { entranceId: args.entranceId }),
      ...(args.side && { side: face(args.side) }),
    };
    spec.relations = existing
      ? all.map((r) => (r === existing ? relation : r))
      : [...all, relation];
  }
}
export function reviewSummary(review?: JointReview) {
  if (!review) return;
  const issue = review.relations.find((r) => r.status !== 'met');
  return {
    digest: review.digest,
    selected: review.selected,
    alternatives: review.alternatives,
    relations: review.relations,
    affected: review.affected,
    changes: review.changes.length,
    firstBlocker: issue?.at,
    approvalRequired: review.approvals.map((p) => ({
      id: p.id,
      reason: p.reason,
      count: p.cells.length,
    })),
    next: review.approvals.length
      ? '请玩家在面板核对差异并确认，工具不能代批。'
      : issue
        ? '按阻挡格取剖面，核对门的用途和外接条件。'
        : '可按当前 digest 选择可行方案。',
  };
}
