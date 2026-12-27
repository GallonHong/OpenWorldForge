import {
  jointProgram,
  townExample,
  type CityPlan,
  type JointRequest,
  type JointSpec,
  type JointReview,
  type PlanDocument,
} from '@owf/client';

export const uses = {
  market: '市场',
  tavern: '酒馆',
  house: '住宅',
  shop: '商铺',
  school: '学校',
  station: '车站',
  lookout: '观景台',
  unknown: '用途待定',
};
export const faces = { '+X': '东', '-X': '西', '+Z': '南', '-Z': '北' };
export const purposes = { customer: '顾客', freight: '货运', public: '公共穿行', resident: '住户' };
export const effects = {
  direct: '直接改动',
  linked: '连带调整',
  protected: '保护不动',
  review: '仅复核',
};
export const relationNames = {
  lowerPier: '下门靠码头',
  upperStreet: '上门接老街',
  outdoor: '保留室外通道',
  facePlaza: '正门朝向广场',
  freightOutside: '货运绕开广场',
};
export const routeNames = {
  indoor: '穿楼',
  outdoor: '关闭穿楼后',
  removed: '拆楼后',
  freight: '送货',
  plaza: '经广场',
  direct: '直达',
  shortcut: '捷径',
};
export function townJointExample(): PlanDocument {
  const doc = townExample('waterfront');
  doc.regions[0]!.name = '滨水山城';
  doc.city!.joint = jointProgram(doc.city!.zones[0]!.regionId, 'waterfront');
  return doc;
}
export function prepareJoint(plan: CityPlan, regionId?: number) {
  const zone = plan.zones.find((z) => z.regionId === regionId) ?? plan.zones[0];
  if (!zone) return plan;
  const spec = jointProgram(zone.regionId, zone.style);
  if (!plan.joint) return { ...plan, joint: spec };
  const existing = plan.joint;
  if (existing.program.some((r) => r.regionId === zone.regionId)) return plan;
  return {
    ...plan,
    joint: {
      ...existing,
      program: [...existing.program, ...spec.program],
      relations: [
        ...(existing.relations ?? []),
        ...(spec.relations ?? []).map((r) => ({ ...r, id: 'r' + zone.regionId + '-' + r.id })),
      ],
    },
  };
}
export function refreshJoint(next: CityPlan): CityPlan {
  if (!next.joint) return next;
  const { selected: _, approvals: __, local: ___, ...spec } = next.joint;
  return { ...next, joint: spec };
}
export function updateJointRequest(spec: JointSpec, id: string, patch: Partial<JointRequest>) {
  const program = spec.program.map((p) => {
    if (p.id !== id) return p;
    const next = { ...p, ...patch };
    if (next.anchor === undefined) delete next.anchor;
    if (next.facing === undefined) delete next.facing;
    if (next.assetId === undefined) {
      delete next.assetId;
      delete next.version;
    }
    return next;
  });
  return { ...spec, program };
}
// A local adjustment is relative to an actual, selected review, never the first
// card in the ranking. Keep only one generation of input and no inherited approvals.
export function localChange(previous: CityPlan, next: CityPlan, review?: JointReview): CityPlan {
  const clean = refreshJoint(next);
  const before = previous.joint,
    after = clean.joint;
  const selected = review?.alternatives.find((a) => a.id === review.selected && a.valid);
  if (!before || !after || !review || !selected || before.program.length !== after.program.length)
    return clean;
  const common = (city: CityPlan) => {
    const { joint, ...layout } = city;
    const { program: _, local: __, selected: ___, approvals: ____, ...rules } = joint!;
    return JSON.stringify([layout, rules]);
  };
  if (common(previous) !== common(next)) return clean;
  const sameIdentity = ({ facing: _, anchor: __, state: ___, ...request }: JointRequest) =>
    JSON.stringify(request);
  let focus: string | undefined;
  for (let i = 0; i < before.program.length; i++) {
    const p = before.program[i]!,
      q = after.program[i]!;
    if (JSON.stringify(p) === JSON.stringify(q)) continue;
    if (focus || p.locked || sameIdentity(p) !== sameIdentity(q)) return clean;
    focus = p.id;
  }
  if (!focus) return clean;
  return {
    ...clean,
    joint: {
      ...after,
      local: {
        strategy: selected.strategy,
        digest: review.digest,
        focus,
        program: structuredClone(before.program),
      },
    },
  };
}
export function playerChange(
  plan: CityPlan,
  next: CityPlan,
  review?: JointReview,
  previous = plan,
): CityPlan {
  if (!plan.joint || !next.joint) return next;
  // Only a fresh choice/approval action can keep its own proof. All ordinary
  // changes (including an input toggled from the flow graph) expire them.
  const joint = next.joint;
  if (
    (joint.selected || joint.approvals) &&
    JSON.stringify(refreshJoint(plan)) === JSON.stringify(refreshJoint(next))
  ) {
    if (joint.selected && JSON.stringify(plan.joint.selected) !== JSON.stringify(joint.selected)) {
      const clean = refreshJoint(next);
      return { ...clean, joint: { ...clean.joint!, selected: joint.selected } };
    }
    if (joint.approvals && JSON.stringify(plan.joint.approvals) !== JSON.stringify(joint.approvals))
      return next;
  }
  return localChange(previous, next, review);
}
