import { spawnSync } from 'node:child_process';
import { it, expect } from 'vitest';
import { bindJointAsset, replacementExample } from './city-asset';
import { parseWorldPlanPreview, isWorldPlan, type PlanDocument } from './world-plan';
import { townJointExample } from '../../../apps/desktop/src/world-planning/joint-edit';
import { PlanningSession } from '../../../apps/desktop/src/world-planning/mcp/planning';
import type { Runs } from '../../../apps/desktop/src/world-planning/mcp/plan-audit';
import type { PlanPanel } from '../../../apps/desktop/src/world-planning/mcp/PlanMcp';

const exe = process.env.OWF_JOINT_PREVIEW_EXE;
function native(doc: PlanDocument, copy = false) {
  const output = spawnSync(exe!, copy ? ['--copy'] : [], {
    input: JSON.stringify(doc),
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 48 * 1024 * 1024,
    timeout: 45000,
  });
  if (output.status !== 0) throw Error(output.error?.message ?? output.stderr.slice(0, 350));
  return JSON.parse(output.stdout);
}
const engine = {
  map: async (doc: PlanDocument) => parseWorldPlanPreview(native(doc)),
  runs: async (doc: PlanDocument) => native(doc, true) as Runs,
};
it.skipIf(!exe)(
  'replays a joint approval and same-camera tavern correction through the native planner',
  async () => {
    const doc = townJointExample();
    const initial = await engine.map(doc),
      review = initial.city?.joint;
    expect(review?.selected, JSON.stringify(review?.alternatives)).toBeTruthy();
    expect(review?.alternatives).toHaveLength(3);
    const journeys = ['indoor', 'outdoor', 'removed'].map((k) =>
      review!.routes.find((r) => r.kind === k)!,
    );
    for (const r of journeys) {
      expect(r.path[0]).toEqual(journeys[0]!.path[0]);
      expect(r.path.at(-1)).toEqual(journeys[0]!.path.at(-1));
    }
    for (const kind of ['split', 'sealed'] as const) {
      const { asset, meta } = replacementExample(kind);
      const proposal = { ...doc, city: bindJointAsset(doc.city!, 'r1-market', asset, meta) };
      const result = (await engine.map(proposal)).city!;
      const candidate = result.joint!;
      expect(candidate.selected, JSON.stringify(candidate.alternatives)).toBeTruthy();
      expect(candidate.objects.find((o) => o.id === 'r1-market')?.assetId).toBe(asset.id);
      if (kind === 'split') {
        expect(candidate.approvals).toEqual([]);
        continue;
      }
      const permission = candidate.approvals[0]!;
      expect(permission.id).toBe('r1-market');
      expect(permission.cells).toHaveLength(2);
      for (const cell of permission.cells)
        expect(
          candidate.changes.some((d) => d.at.join() === cell.join() && d.before !== d.after),
        ).toBe(true);
      proposal.city.joint!.approvals = [{ id: permission.id, digest: permission.digest }];
      expect(isWorldPlan(proposal)).toBe(true);
      const approved = (await engine.map(proposal)).city!;
      expect(approved.valid, JSON.stringify(approved.issues)).toBe(true);
      expect(approved.joint!.approvals).toEqual([]);
    }
    const panel: PlanPanel = {
      doc,
      preview: initial,
      selection: 1,
      disabled: false,
      commit(next) {
        panel.doc = next;
      },
      undo() {
        panel.doc = doc;
      },
    };
    const session = new PlanningSession(
      () => panel,
      true,
      () => {},
      engine,
    );
    const call = (name: string, args: Record<string, unknown>) =>
      session.call(
        name,
        { batchId: session.batchId, revision: 0, ...args },
        new AbortController().signal,
      );
    const door = review!.objects.find((o) => o.id === 'r1-tavern')!.doors[0]!;
    const current = await call('plan_observe', {
      textOnly: true,
      centerX: door.at[0],
      centerZ: door.at[2],
      span: 36,
    });
    const facing = door.face === '+X' ? 'west' : 'east';
    const args = {
      opId: 'turn',
      regionId: 1,
      objectId: 'r1-tavern',
      frameId: current.frameId,
      facing,
    };
    const proposal = await call('plan_adjust', args);
    expect(
      proposal.canApply,
      JSON.stringify({ error: proposal.error, blocked: proposal.blocked, joint: proposal.joint }),
    ).toBe(true);
    expect(proposal.frame).toMatchObject({
      center: [door.at[0], expect.any(Number), door.at[2]],
      span: 36,
    });
    expect(proposal.difference).toMatchObject({ changed: expect.any(Number) });
    const changed = (proposal.difference as { changed: number }).changed;
    expect(changed).toBeGreaterThan(0);
    expect(proposal.joint).toMatchObject({ changes: changed });

    expect((await call('plan_adjust', args)).replayed).toBe(true);
    expect(
      (await call('plan_apply', { opId: 'commit', previewId: proposal.previewId })).worldWrites,
    ).toBe(0);
    expect(panel.doc.city!.joint!.program.find((o) => o.id === 'r1-tavern')!.facing).toBe(
      facing === 'east' ? '+X' : '-X',
    );
    expect(panel.doc.city?.joint?.local).toMatchObject({
      digest: review!.digest,
      focus: 'r1-tavern',
      program: doc.city!.joint!.program,
    });
    const reloaded: PlanDocument = JSON.parse(JSON.stringify(panel.doc));
    expect(isWorldPlan(reloaded)).toBe(true);
    const replay = await engine.map(reloaded);
    expect(replay.city?.joint?.selected).toBe((proposal.joint as { selected: string }).selected);
    expect(replay.city?.joint?.changes.length).toBe(changed);
    expect(replay.city?.joint?.alternatives.filter((a) => a.valid).map((a) => a.strategy)).toEqual([
      panel.doc.city!.joint!.local!.strategy,
    ]);
    await call('plan_undo', { opId: 'undo', revision: 1 });
    expect(panel.doc).toBe(doc);
  },
  180000,
);
