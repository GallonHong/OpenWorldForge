import { describe, it, expect } from 'vitest';
import {
  bridgeExample,
  isCityPlan,
  isWorldPlan,
  townExample,
  type CityPlan,
  type JointSpec,
  type JointReview,
} from './world-plan';
import {
  playerChange,
  prepareJoint,
  townJointExample,
  updateJointRequest,
} from '../../../apps/desktop/src/world-planning/joint-edit';
import {
  record,
  travel,
  type DraftHistory,
} from '../../../apps/desktop/src/world-planning/plan-edit';

describe('player-controlled joint siting', () => {
  it('keeps older templates unmodified and uses stable region identities on reload', () => {
    const ref = townExample('waterfront'),
      next = townJointExample();
    expect(ref.city!.joint).toBeUndefined();
    expect(next.city!.assets).toEqual(ref.city!.assets);
    expect(next.city!.joint!.program.map((r) => r.id)).toEqual([
      'r1-market',
      'r1-tavern',
      'r1-house',
      'r1-shop',
    ]);
    expect(isWorldPlan(JSON.parse(JSON.stringify(next)))).toBe(true);
    expect(townExample('waterfront')).toEqual(ref);
    const expanded = prepareJoint(
      { ...next.city!, zones: [...next.city!.zones, { ...next.city!.zones[0]!, regionId: 7 }] },
      7,
    );
    expect(isCityPlan(expanded)).toBe(true);
    expect(prepareJoint(expanded, 7)).toBe(expanded);
    expect(expanded.joint!.program.filter((p) => p.regionId === 7)).toHaveLength(4);
  });
  it('invalidates previous choices and approvals only on edited inputs, leaving hand routes and old undo state intact', () => {
    const doc = bridgeExample(),
      base = prepareJoint(doc.city!, 1),
      proof = 'd'.repeat(64);
    const joint: JointSpec = {
      ...base.joint!,
      selected: { strategy: 'split', digest: proof },
      approvals: [{ id: 'r1-market', digest: proof }],
      protected: [
        [
          [0, 60, -4],
          [12, 72, 2],
        ],
      ],
    };
    const before = { ...base, joint };
    for (const mode of ['auto', 'semi', 'manual'] as const) {
      const changed = playerChange(before, {
        ...before,
        mode,
        joint: updateJointRequest(joint, 'r1-tavern', { facing: '+Z' }),
      });
      expect(changed.streets).toEqual(doc.city!.streets);
      expect(changed.joint?.protected).toEqual(joint.protected);
      expect(changed.joint?.selected).toBeUndefined();
      expect(changed.joint?.approvals).toBeUndefined();
      expect(changed.joint?.program.find((p) => p.id === 'r1-tavern')?.facing).toBe('+Z');
      expect(isCityPlan(changed)).toBe(true);
      const old: DraftHistory = { past: [], future: [], now: { doc: { ...doc, city: before } } };
      const after = record(old, { doc: { ...doc, city: changed } });
      const undone = travel(after, false);
      expect(undone.now.doc.city).toBe(before);
      expect(travel(undone, true).now.doc.city).toBe(changed);
    }
    const choice: CityPlan = {
      ...before,
      joint: { ...joint, selected: { strategy: 'terrace', digest: proof } },
    };
    expect(playerChange(before, choice).joint?.selected?.strategy).toBe('terrace');
    const approved = {
      ...before,
      joint: { ...joint, approvals: [{ id: 'r1-tavern', digest: proof }] },
    };
    expect(playerChange(before, approved).joint?.approvals).toEqual(approved.joint.approvals);
  });
});
it('binds only a single object pose edit to the previous winning strategy and never nests old guards', () => {
  const doc = townJointExample(),
    plan = doc.city!,
    spec = plan.joint!,
    digest = 'b'.repeat(64);
  spec.approvals = [{ id: 'r1-shop', digest }];
  spec.selected = { digest, strategy: 'split' };
  const review = {
    selected: 'B',
    digest,
    alternatives: [
      { id: 'A', strategy: 'split', valid: true },
      { id: 'B', strategy: 'terrace', valid: true },
    ],
  } as JointReview;
  for (const patch of [
    { facing: '+Z' as const },
    { anchor: [12, -33] as [number, number] },
    { state: 'closed' as const },
    { state: 'removed' as const },
  ]) {
    const next = playerChange(
      plan,
      { ...plan, joint: updateJointRequest(spec, 'r1-market', patch) },
      review,
    );
    expect(next.joint?.local).toEqual({
      digest,
      strategy: 'terrace',
      focus: 'r1-market',
      program: spec.program,
    });
    expect(next.joint?.selected).toBeUndefined();
    expect(next.joint?.approvals).toBeUndefined();
    expect(next.joint?.local?.program[0]).not.toBe(spec.program[0]);
    expect(isCityPlan(next)).toBe(true);
    const moved = playerChange(
      next,
      { ...next, joint: updateJointRequest(next.joint!, 'r1-shop', { anchor: [8, 12] }) },
      { ...review, digest: 'c'.repeat(64) },
    );
    expect(moved.joint!.local?.program).toEqual(next.joint!.program);
    expect(moved.joint!.local?.digest).toBe('c'.repeat(64));
    expect(playerChange(next, { ...next, width: 7 }, review).joint?.local).toBeUndefined();
    expect(
      playerChange(next, { ...next, joint: { ...next.joint!, relations: [] } }, review).joint
        ?.local,
    ).toBeUndefined();
    expect(
      playerChange(
        plan,
        { ...next, joint: updateJointRequest(next.joint!, 'r1-tavern', { state: 'removed' }) },
        review,
      ).joint?.local,
    ).toBeUndefined();
  }
  expect(
    playerChange(
      plan,
      { ...plan, joint: updateJointRequest(spec, 'r1-market', { use: 'school' }) },
      review,
    ).joint?.local,
  ).toBeUndefined();
});
