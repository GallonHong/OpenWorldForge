import { it, expect, vi } from 'vitest';
import {
  cityExample,
  jointProgram,
  type PlanPreview,
  type JointReview,
  type PlanDocument,
} from './world-plan';
import { PlanningSession } from '../../../apps/desktop/src/world-planning/mcp/planning';
import { planCamera, PlanFrames } from '../../../apps/desktop/src/world-planning/mcp/plan-frames';
import type { PlanPanel } from '../../../apps/desktop/src/world-planning/mcp/PlanMcp';
import type { Runs } from '../../../apps/desktop/src/world-planning/mcp/plan-audit';

const digest = 'b'.repeat(64);
function preview(): PlanPreview {
  const joint: JointReview = {
    version: 1,
    digest,
    selected: 'A',
    alternatives: [
      {
        id: 'A',
        strategy: 'split',
        label: '错层',
        valid: true,
        reasons: [],
        score: 1,
        metrics: {
          reachable: 1,
          unreachable: 0,
          unknown: 0,
          frontages: 1,
          plazaTrips: 0,
          throughTrips: 0,
          indoorTrips: 0,
          freightTrips: 0,
          freightUnserved: 0,
          steepSteps: 0,
          detour: 0,
          walk: 16,
          climb: 10,
          freightCrossings: 0,
          earthwork: 6,
          shortcuts: 0,
          protectedChanges: 0,
          unrelatedChanges: 0,
        },
      },
    ],
    objects: [
      {
        id: 'r1-market',
        regionId: 1,
        use: 'market',
        level: 'L2',
        origin: [30, 63, 12],
        bounds: [
          [30, 63, 12],
          [36, 76, 18],
        ],
        state: 'open',
        rotation: 0,
        lotId: 'l1',
        locked: false,
        doors: [
          {
            id: 'upper',
            purpose: 'public',
            at: [32, 74, 18],
            face: '+Z',
            reserved: false,
            streetId: 'high',
            path: [],
            height: 2,
            width: 1,
          },
          {
            id: 'lower',
            purpose: 'freight',
            at: [32, 64, 18],
            face: '+Z',
            reserved: false,
            streetId: 'low',
            path: [],
            height: 2,
            width: 1,
          },
        ],
        approach: [],
        support: [],
      },
    ],
    routes: [],
    relations: [],
    affected: [],
    changes: [],
    approvals: [],
  };
  return {
    columns: Array.from({ length: 16384 }, () => [63, null, false, false, false]),
    city: {
      joint,
      valid: true,
      streets: [],
      lots: [],
      buildings: [],
      issues: [],
      junctions: [],
      roadCells: [],
    },
  };
}
function runs(): Runs {
  return {
    offset: [-64, 63, -64],
    height: 16,
    palette: ['minecraft:air', 'minecraft:stone'],
    runs: [
      [0, 0, 0, 1, 1],
      [96, 82, 0, 12, 1],
      [127, 127, 0, 1, 1],
    ],
  };
}
function setup(write = true, selected?: number) {
  const doc = cityExample(true);
  doc.city!.joint = jointProgram(1);
  const history: PlanDocument[] = [];
  const panel: PlanPanel = {
    doc,
    preview: preview(),
    disabled: false,
    selection: 1,
    commit(next) {
      history.push(panel.doc);
      panel.doc = next;
    },
    undo() {
      panel.doc = history.pop()!;
    },
  };
  const engine = {
    map: vi.fn(async (_doc: PlanDocument) => preview()),
    runs: vi.fn(async () => runs()),
  };
  const s = new PlanningSession(
    () => panel,
    write,
    () => {},
    engine,
    selected,
  );
  const call = (name: string, args: Record<string, unknown> = {}) =>
    s.call(name, { batchId: s.batchId, revision: 0, ...args }, new AbortController().signal);
  return { s, call, history, engine, panel };
}
it('keeps the visible hits for signed edges, overlapping door projections and separate aperture slices', async () => {
  const { call } = setup();
  const context = await call('plan_context', { textOnly: true });
  expect(context.frame).toMatchObject({ view: 'top', image: 'text', width: 384, reason: 'start' });
  expect((await call('plan_context')).frame).toBeUndefined();
  const locate = (x: number, y: number) => call('plan_locate', { x, y, frameId: context.frameId });
  expect((await locate(0, 0)).hit).toMatchObject({ at: [-64, 63, -64] });
  expect((await locate(383, 383)).hit).toMatchObject({ at: [63, 63, 63] });
  expect((await locate(384, 0)).error).toMatchObject({ code: 'INVALID_PIXEL' });
  const overlap = await locate(289, 247);
  expect(overlap.ambiguous).toBe(true);
  expect(overlap.markers).toMatchObject([
    { entranceId: 'upper', at: [32, 74, 18] },
    { entranceId: 'lower', at: [32, 64, 18] },
  ]);
  const relation = {
    opId: 'freight',
    objectId: 'r1-market',
    regionId: 1,
    entranceId: 'lower',
    relation: 'freightOutside',
    required: true,
  };
  expect(
    (await call('plan_relation', { ...relation, frameId: context.frameId })).error,
  ).toMatchObject({ code: 'AMBIGUOUS' });
  for (const sliceY of [74, 64]) {
    const section = await call('plan_observe', { view: 'section', sliceY });
    const found = await call('plan_locate', { x: 289, y: 247, frameId: section.frameId });
    expect(found).toMatchObject({
      ambiguous: false,
      hit: { at: [32, sliceY, 18], source: 'block', face: '+Y' },
    });
    if (sliceY === 64) {
      const result = await call('plan_relation', { ...relation, frameId: section.frameId });
      expect(result).toMatchObject({
        effective: true,
        frame: { view: 'section', center: [0, 64, 0] },
      });
    }
  }
  expect((await locate(0, 0)).error).toMatchObject({ code: 'STALE_FRAME' });
});
it('takes the first occupied voxel in oblique and pedestrian views and preserves text on missing canvas', () => {
  const frames = new PlanFrames(),
    map = preview(),
    ref = { batchId: 'a', revision: 1 };
  for (const view of ['iso', 'walk', 'roads', 'trips', 'unreachable']) {
    const camera = planCamera(
      { view, centerX: 32, centerZ: view === 'walk' ? 23 : 18, sliceY: 65, span: 24 },
      map,
    );
    const r = frames.capture(ref, map, camera, 'manual', false, runs());
    expect(r.frame.image).toBe('unavailable');
    if (view === 'walk' || view === 'iso') {
      const result = frames.locate(ref, { x: 192, y: 192, frameId: r.frameId });
      expect(result.hit).toMatchObject({
        at: [32, view === 'walk' ? 67 : 65, 18],
        source: 'block',
      });
    }
  }
});
it('does not count no-ops, retries or queries towards a three-edit interval, invalidates old frames on regeneration', async () => {
  const { call } = setup();
  const change = (spacing: number, previewId?: unknown, requestId?: string) =>
    call('plan_style', { regionId: 1, style: 'oldtown', spacing, previewId, requestId });
  const first = await change(19, undefined, 'edit1');
  expect(first.frame).toBeUndefined();
  expect((await change(19, undefined, 'edit1')).replayed).toBe(true);
  expect((await change(22, undefined, 'edit1')).error).toMatchObject({ code: 'OP_CONFLICT' });
  const same = await change(19, first.previewId);
  expect(same.effective).toBe(false);
  await call('plan_inspect');
  const second = await change(20, same.previewId);
  expect(second.frame).toBeUndefined();
  const third = await change(21, second.previewId);
  expect(third.frame).toMatchObject({ reason: 'interval' });
  const regen = await call('plan_preview', { previewId: third.previewId });
  expect(regen.frame).toBeUndefined();
  expect(
    (await call('plan_locate', { frameId: third.frameId, previewId: regen.previewId, x: 0, y: 0 }))
      .error,
  ).toMatchObject({ code: 'STALE_FRAME' });
});
it('reuses exactly the same framing, protects decisions and accepts one undoable edit only', async () => {
  const { call, engine, panel, history } = setup();
  panel.doc.city!.joint!.approvals = [{ id: 'r1-market', digest }];
  panel.doc.city!.joint!.selected = { strategy: 'realign', digest };
  const original = panel.doc;
  const frame = await call('plan_observe', { centerX: 31, centerZ: 14, span: 28, view: 'top' });
  const args = {
    opId: 'turn',
    frameId: frame.frameId,
    regionId: 1,
    objectId: 'r1-market',
    facing: 'east',
  };
  const change = await call('plan_adjust', args);
  expect(change).toMatchObject({
    canApply: true,
    frame: { reason: 'correction', center: [31, 63, 14], span: 28 },
  });
  expect(engine.map.mock.calls[0]![0].city!.joint!.selected).toBeUndefined();
  const adjusted = engine.map.mock.calls[0]![0].city!.joint!;
  expect(adjusted.approvals).toBeUndefined();
  expect(adjusted.local).toEqual({
    strategy: 'split',
    digest,
    focus: 'r1-market',
    program: original.city!.joint!.program,
  });
  expect(adjusted.local!.program).not.toBe(original.city!.joint!.program);
  expect(original.city!.joint!.approvals).toEqual([{ id: 'r1-market', digest }]);
  expect((await call('plan_adjust', args)).replayed).toBe(true);
  expect((await call('plan_adjust', { ...args, opId: 'another' })).error).toMatchObject({
    code: 'STALE_FRAME',
  });
  const apply = { opId: 'ok', previewId: change.previewId };
  await call('plan_apply', apply);
  expect((await call('plan_apply', apply)).replayed).toBe(true);
  expect(history).toHaveLength(1);
  expect(panel.doc.city!.joint!.program[0]!.facing).toBe('+X');
  await call('plan_undo', { opId: 'undo', revision: 1 });
  expect(panel.doc).toBe(original);
});
it('blocks stale alternatives, scoped choices and pending interior changes', async () => {
  const action = { digest, alternativeId: 'A', opId: 'pick' };
  expect((await setup(true, 1).call('plan_choose', action)).error).toBeTruthy();
  const { call, engine, history } = setup();
  expect((await call('plan_choose', { ...action, digest: 'e'.repeat(64) })).error).toBeTruthy();
  const pending = preview();
  pending.city!.joint!.approvals.push({
    id: 'r1-market',
    digest,
    reason: '门被墙挡住',
    cells: [[32, 64, 18]],
  });
  engine.map.mockResolvedValue(pending);
  const result = await call('plan_choose', action);
  expect(result).toMatchObject({ canApply: false, valid: false, frame: { reason: 'conflict' } });
  expect(
    (await call('plan_apply', { opId: 'x', previewId: result.previewId })).error,
  ).toMatchObject({ code: 'BLOCKED' });
  expect(history).toHaveLength(0);
});
it('expires local guards on ordinary MCP edits, and cannot create them for unrelated input', async () => {
  const { call, panel, engine } = setup();
  const before = panel.doc.city!.joint!;
  before.local = {
    strategy: 'split',
    digest,
    focus: 'r1-market',
    program: structuredClone(before.program),
  };
  before.program[0]!.facing = '+Z';
  before.approvals = [{ id: 'r1-shop', digest }];
  const proposal = await call('plan_style', { regionId: 1, style: 'oldtown', spacing: 27 });
  expect(proposal.effective).toBe(true);
  expect(engine.map.mock.calls[0]![0].city?.joint?.local).toBeUndefined();
  expect(before.local?.focus).toBe('r1-market');
  expect(before.approvals).toHaveLength(1);
  const initial = await call('plan_observe', { textOnly: true });
  const result = await call('plan_relation', {
    regionId: 1,
    objectId: 'r1-market',
    frameId: initial.frameId,
    relation: 'facePlaza',
    required: false,
    opId: 'plaza',
  });
  expect(result.effective).toBe(true);
  expect(engine.map.mock.calls.at(-1)![0].city?.joint?.local).toBeUndefined();
});
