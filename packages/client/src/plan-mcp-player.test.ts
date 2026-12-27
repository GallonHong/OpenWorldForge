import { describe, it, expect } from 'vitest';
import {
  bridgeExample,
  isCityPlan,
  isWorldPlan,
  townExample,
  type CityPlan,
  type JointSpec,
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
