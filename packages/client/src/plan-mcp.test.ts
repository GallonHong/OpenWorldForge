import { spawnSync } from 'node:child_process';
import { parseWorldPlanPreview, unpackWorldPlan } from './world-plan';
import { createSchematic, encodeSchematic, decodeSchematic } from './archivox';
import { expect, it, vi } from 'vitest';
import {
  cityExample,
  townExample,
  riverValleyExample,
  type PlanDocument,
  type PlanPreview,
} from './world-plan';
import { PlanningSession } from '../../../apps/desktop/src/world-planning/mcp/planning';
import type { PlanPanel } from '../../../apps/desktop/src/world-planning/mcp/PlanMcp';
import {
  blockDifference,
  mapDigest,
  type Runs,
} from '../../../apps/desktop/src/world-planning/mcp/plan-audit';

const sample = (): PlanPreview => ({
  columns: [[64, null, false, true, false]],
  city: {
    valid: true,
    streets: [],
    lots: [{ id: 'l1', regionId: 1, cells: [[21, -12]], frontage: [[21, -12]], reason: '' }],
    buildings: [
      {
        lotId: 'l1',
        assetId: 'owf-demo-shop',
        version: 1,
        origin: [20, 65, -16],
        size: [5, 4, 5],
        rotation: 0,
        entrance: [22, 65, -12],
        path: [[22, 65, -11]],
      },
    ],
    junctions: [],
    roadCells: [],
    issues: [],
  },
});
const simple = (): Runs => ({
  offset: [-64, 64, -64],
  height: 3,
  palette: ['minecraft:air', 'minecraft:stone', 'minecraft:sand'],
  runs: [[0, 0, 0, 2, 1]],
});
function setup(write = true, doc = cityExample(true), selected?: number) {
  const history: PlanDocument[] = [];
  const panel: PlanPanel = {
    doc,
    selection: 1,
    preview: sample(),
    disabled: false,
    commit: (next) => {
      history.push(panel.doc);
      panel.doc = next;
    },
    undo: () => {
      panel.doc = history.pop()!;
    },
  };
  const engine = {
    map: vi.fn(async (_doc: PlanDocument) => sample()),
    runs: vi.fn(async (_doc: PlanDocument) => simple()),
  };
  const session = new PlanningSession(
    () => panel,
    write,
    () => {},
    engine,
    selected,
  );
  const request = (
    name: string,
    args: Record<string, unknown> = {},
    signal = new AbortController().signal,
  ) => session.call(name, { batchId: session.batchId, revision: 0, ...args }, signal);
  return { panel, session, request, history, engine };
}

it('compares actual world heights and block states rather than local indices or palette order', async () => {
  const b = simple();
  b.offset[1] = 65;
  b.palette = ['minecraft:air', 'minecraft:sand', 'minecraft:stone'];
  b.runs = [[0, 0, 0, 2, 2]];
  expect(blockDifference(simple(), b)).toEqual({
    added: 1,
    removed: 1,
    replaced: 0,
    unchanged: 1,
    changed: 2,
  });
  b.runs[0]![4] = 1;
  expect(blockDifference(simple(), b)).toEqual({
    added: 1,
    removed: 1,
    replaced: 1,
    unchanged: 0,
    changed: 3,
  });
  expect(
    await mapDigest({
      ...sample(),
      stats: { recomputedPages: 64, reusedPages: 0, painted: 1, trees: 1 },
    }),
  ).toEqual(await mapDigest(sample()));
});

it('composes scoped previews, invalidates older ids, applies and undoes via panel history exactly once', async () => {
  const { request, panel, history, engine } = setup();
  const base = panel.doc;
  const style = await request('plan_style', { regionId: 1, style: 'oldtown', spacing: 28 });
  const route = await request('plan_mainline', {
    previewId: style.previewId,
    streetId: 5,
    width: 3,
    points: [
      [20, -32],
      [20, 30],
    ],
  });
  expect(engine.map.mock.calls.at(-1)?.[0]?.city).toMatchObject({
    mode: 'semi',
    zones: [{ style: 'oldtown', spacing: 28 }],
    streets: [{ id: 5, width: 3 }],
  });
  expect(route.canApply).toBe(true);
  expect(history).toHaveLength(0);
  expect(
    (await request('plan_apply', { opId: 'a', previewId: style.previewId })).error,
  ).toMatchObject({ code: 'STALE_PREVIEW' });
  const args = { opId: 'b', previewId: route.previewId };
  expect(await request('plan_apply', args)).toMatchObject({ revision: 1, worldWrites: 0 });
  expect(await request('plan_apply', args)).toMatchObject({ revision: 1, replayed: true });
  expect(history).toHaveLength(1);
  expect(panel.doc).not.toBe(base);
  expect((await request('plan_undo', { opId: 'b', revision: 1 })).error).toMatchObject({
    code: 'OP_CONFLICT',
  });
  expect(await request('plan_undo', { opId: 'c', revision: 1 })).toMatchObject({
    revision: 2,
    worldWrites: 0,
  });
  expect(panel.doc).toBe(base);
  expect((await request('plan_undo', { opId: 'd', revision: 2 })).error).toMatchObject({
    code: 'NO_UNDO',
  });
});

it('does not expose model contents or read unbound versions, skips one lot then retries it', async () => {
  const { request, engine } = setup();
  for (const name of ['plan_context', 'plan_inspect', 'plan_asset']) {
    const reply = await request(name, { assetId: 'owf-demo-shop', version: 1 });
    expect(reply.error).toBeUndefined();
    expect(JSON.stringify(reply)).not.toMatch(/"blocks"|"palette"|木屋小铺/);
  }
  expect(
    (await request('plan_asset', { assetId: 'owf-demo-shop', version: 2 })).error,
  ).toMatchObject({ code: 'NOT_BOUND' });
  const first = await request('plan_lot', { lotId: 'l1', action: 'skip' });
  expect(engine.map.mock.calls.at(-1)?.[0]?.city?.omit).toEqual(['l1']);
  await request('plan_lot', { previewId: first.previewId, lotId: 'l1', action: 'retry' });
  expect(engine.map.mock.calls.at(-1)?.[0]?.city?.omit ?? []).toEqual([]);
  expect((await request('plan_lot', { lotId: 'other', action: 'skip' })).error).toBeDefined();
});

it('honors planning-only, area, protection, grant and stale-document boundaries', async () => {
  const { request, panel, session, history } = setup(false);
  const args = { regionId: 1, style: 'oldtown' };
  const { previewId } = await request('plan_style', args);
  expect((await request('plan_apply', { previewId, opId: 'apply' })).error).toMatchObject({
    code: 'READ_ONLY',
  });
  expect((await request('plan_cancel', { previewId, opId: 'discard' })).operation).toBe(
    'plan_cancel',
  );
  expect((await request('plan_inspect', { previewId })).error).toMatchObject({
    code: 'STALE_PREVIEW',
  });
  panel.doc = structuredClone(panel.doc);
  expect((await request('plan_style', args)).error).toMatchObject({ code: 'STALE_REVISION' });
  session.close();
  expect((await request('plan_context')).error).toMatchObject({ code: 'REVOKED' });
  expect(history).toHaveLength(0);
  const scoped = setup(true, riverValleyExample(), 1);
  expect(
    (await scoped.request('plan_landscape', { regionId: 3, density: 72 })).error,
  ).toBeDefined();
  expect((await scoped.request('plan_landscape', { regionId: 1, height: 25 })).canApply).toBe(true);
  const restricted = setup(true, cityExample(true), 1);
  expect(
    (
      await restricted.request('plan_mainline', {
        streetId: 2,
        points: [
          [1, 2],
          [3, 4],
        ],
        width: 3,
      })
    ).error,
  ).toBeDefined();
  const doc = cityExample(true);
  doc.nature = { locks: [1], bindings: [], keep: [], reeds: 0 };
  expect((await setup(true, doc).request('plan_style', args)).error).toBeDefined();
});

it('blocks publication after revocation, manual editing or a bad native blueprint', async () => {
  for (const action of ['close', 'edit', 'abort']) {
    const { request, session, panel, history, engine } = setup();
    const ctl = new AbortController();
    engine.map.mockImplementationOnce(async () => {
      if (action === 'close') session.close();
      if (action === 'edit') panel.doc = structuredClone(panel.doc);
      if (action === 'abort') ctl.abort();
      return sample();
    });
    const reply = await request('plan_style', { regionId: 1, style: 'hillside' }, ctl.signal);
    expect(reply.error).toBeDefined();
    expect(reply.previewId).toBeUndefined();
    expect(history).toHaveLength(0);
  }
  const { request, engine, history } = setup();
  engine.runs.mockRejectedValueOnce(Error('高度超限'));
  const blocked = await request('plan_style', { regionId: 1, style: 'hillside' });
  expect(blocked).toMatchObject({
    valid: false,
    canApply: false,
    blocked: expect.stringContaining('高度超限'),
  });
  expect(
    (await request('plan_apply', { opId: 'x', previewId: blocked.previewId })).error,
  ).toMatchObject({ code: 'BLOCKED' });
  expect(history).toHaveLength(0);
});

it('never unlocks a pinned building and rejects a conflicting regeneration', async () => {
  const doc = cityExample(true);
  doc.city!.pins = [
    { lotId: 'l1', assetId: 'owf-demo-shop', version: 1, origin: [20, 65, -16], rotation: 0 },
  ];
  const { request, engine, history } = setup(true, doc);
  expect((await request('plan_lot', { lotId: 'l1', action: 'skip' })).error).toMatchObject({
    message: expect.stringContaining('已锁定'),
  });
  expect(engine.map).not.toHaveBeenCalled();
  const invalid = sample();
  invalid.city!.valid = false;
  invalid.city!.issues = [{ code: 'retained', message: '保留项与主线相交', at: [20, -16] }];
  engine.map.mockResolvedValueOnce(invalid);
  const proposal = await request('plan_style', { regionId: 1, style: 'oldtown' });
  expect(proposal).toMatchObject({
    valid: false,
    canApply: false,
    preserved: { pinnedBuildings: ['l1'] },
  });
  expect(engine.map.mock.calls[0]![0].city!.pins).toEqual(doc.city!.pins);
  expect(
    (await request('plan_apply', { opId: 'bad', previewId: proposal.previewId })).error,
  ).toMatchObject({ code: 'BLOCKED' });
  expect(history).toEqual([]);
});

it('leaves an existing hand-drawn bridge untouched', async () => {
  const doc = cityExample(true, 'manual');
  Object.assign(doc.city!.streets[0]!, { bridge: true, width: 13 });
  const { request, engine } = setup(true, doc);
  const response = await request('plan_mainline', {
    streetId: 1,
    width: 5,
    points: [
      [35, -44],
      [35, 44],
    ],
  });
  expect(response.error).toMatchObject({ message: expect.stringContaining('桥梁') });
  expect(engine.map).not.toHaveBeenCalled();
  expect(doc.city!.streets[0]).toMatchObject({ bridge: true, width: 13 });
});

it('filters by native zone and lot, distinguishes a pier from its nearby market and explains only observed facts', async () => {
  const doc = townExample('waterfront');
  const { request, panel, history } = setup(false, doc);
  const preview = panel.preview!,
    city = preview.city!;
  const at = (x: number, z: number) => x + 64 + 128 * (z + 64);
  preview.columns = Array.from({ length: 128 * 128 }, () => [64, null, false, false, false]);
  preview.columns[at(20, -12)] = [62, 63, false, false, false];
  preview.columns[at(23, -12)] = [67, null, false, false, false];
  city.roadCells = [[22, -11]];
  city.streets = [
    {
      id: 's',
      width: 3,
      manual: false,
      tier: 'lane',
      points: [
        [22, 65, -11],
        [23, 65, -11],
      ],
    },
  ];
  const b = city.buildings[0]!;
  b.assetId = 'owf-fish-market';
  city.places = [
    { kind: 'pier', regionId: 1, at: [20, 64, -12] },
    { kind: 'fishMarket', regionId: 1, lotId: 'l1', at: [22, 65, -12] },
    { kind: 'pier', regionId: 2, at: [22, 64, -12] },
  ];
  const overview = await request('plan_inspect', { limit: 1 });
  expect(overview).toMatchObject({
    city: {
      tiers: { lane: 1 },
      placeCounts: { pier: 2, fishMarket: 1 },
      places: 3,
      parcels: [{ id: 'l1', places: ['fishMarket'], building: { source: 'builtin' } }],
    },
    nextOffset: 1,
  });
  const pier = await request('plan_places', { regionId: 1, limit: 1 });
  expect(pier).toMatchObject({
    total: 2,
    nextOffset: 1,
    places: [{ kind: 'pier', waterDistance: 0, pierDistance: null, lot: undefined }],
  });
  const info = await request('plan_places', { kind: 'fishMarket', regionId: 1, lotId: 'l1' });
  expect(info).toMatchObject({
    total: 1,
    places: [
      {
        kind: 'fishMarket',
        waterDistance: 2,
        pierDistance: 2,
        relief: 5,
        lot: {
          regionId: 1,
          building: {
            source: 'builtin',
            assetId: 'owf-fish-market',
            endsOnRoad: true,
            roadEnd: [22, 65, -11],
          },
        },
      },
    ],
  });
  const reverse = await request('plan_asset', { assetId: 'owf-fish-market', version: 1 });
  expect(reverse).toMatchObject({
    source: 'builtin',
    builtin: '鱼市',
    placements: 1,
    sites: [{ lotId: 'l1', places: ['fishMarket'] }],
  });
  expect((await request('plan_asset', { assetId: 'owf-tavern', version: 1 })).error).toMatchObject({
    code: 'NOT_BOUND',
  });
  expect((await request('plan_places', { lotId: 'unknown' })).error).toMatchObject({
    code: 'NOT_BOUND',
  });
  expect((await request('plan_places', { regionId: 1, offset: 1 })).places).toEqual(info.places);
  expect(history).toHaveLength(0);
});

it('keeps the optional facility switch, scopes queries to the candidate and never adds a built-in asset to the document', async () => {
  const { request, engine, panel, history } = setup(true);
  engine.map.mockImplementation(async (doc) => {
    const map = sample();
    if (doc.city!.zones[0]!.landmarks) {
      map.city!.places = [{ kind: 'lookout', regionId: 1, at: [22, 65, -12], lotId: 'l1' }];
      map.city!.buildings[0]!.assetId = 'owf-lookout';
    }
    return map;
  });
  const first = await request('plan_style', { regionId: 1, style: 'hillside' });
  expect(first.city).toMatchObject({ places: 0 });
  expect(engine.map.mock.calls[0]![0].city!.zones[0]).not.toHaveProperty('landmarks');
  const active = await request('plan_style', { regionId: 1, style: 'hillside', landmarks: true });
  expect(active.city).toMatchObject({ places: 1, placeCounts: { lookout: 1 } });
  expect(await request('plan_places', { previewId: active.previewId })).toMatchObject({
    total: 1,
    places: [{ kind: 'lookout', pierDistance: null, waterDistance: null }],
  });
  expect(await request('plan_places')).toMatchObject({ total: 0 });
  const retained = await request('plan_style', {
    regionId: 1,
    previewId: active.previewId,
    style: 'oldtown',
  });
  expect(retained.city).toMatchObject({ places: 1 });
  const off = await request('plan_style', {
    regionId: 1,
    style: 'oldtown',
    landmarks: false,
    previewId: retained.previewId,
  });
  expect(off.city).toMatchObject({ places: 0 });
  expect((await request('plan_places', { previewId: active.previewId })).error).toMatchObject({
    code: 'STALE_PREVIEW',
  });
  expect(panel.doc.city!.assets.map((a) => a.id)).toEqual(['owf-demo-shop']);
  expect(history).toHaveLength(0);
});

it('keeps omitted lots, blocked fits and an existing doorway without a verified road end distinct', async () => {
  const { panel, request } = setup(false);
  const city = panel.preview!.city!;
  panel.doc.city!.omit = ['skipped'];
  const lot = city.lots[0]!;
  city.lots.push(
    { ...lot, id: 'skipped', reason: '已跳过' },
    { ...lot, id: 'blocked', reason: '门口不通或地基受阻' },
  );
  expect(await request('plan_places', { lotId: 'l1' })).toMatchObject({
    lot: { occupancy: 'built', building: { endsOnRoad: false } },
  });
  expect(await request('plan_places', { lotId: 'skipped' })).toMatchObject({
    lot: { occupancy: 'omitted', omitted: true, building: undefined },
  });
  expect(await request('plan_places', { lotId: 'blocked' })).toMatchObject({
    emptyReason: '该地块未落位。门口不通或地基受阻',
    lot: { occupancy: 'unplaced', omitted: false, building: undefined },
  });
});

it('ranks measured routes without turning missing grades into flat streets or leaking full paths', async () => {
  const { panel, request, history, engine } = setup(false);
  const points: [number, number, number][] = Array.from({ length: 1000 }, (_, i) => [i, 64, 0]);
  const route = { id: 'level', tier: 'lane' as const, manual: false, width: 5, points };
  const grade = {
    relief: 0,
    ascent: 0,
    descent: 0,
    maxStep: 0,
    maxCut: 4,
    maxFill: 2,
    maxRunRise: 0,
    switchbacks: 0,
  };
  const ramp = { ...grade, maxStep: 1, relief: 3, ascent: 3, maxRunRise: 3, maxCut: 0, maxFill: 1 };
  panel.preview!.city!.streets = [
    { ...route, id: 'no-measurement', tier: undefined },
    { ...route, id: 'ramp', grade: ramp },
    { ...route, id: 'early', grade: { ...ramp, maxRunRise: undefined } },
    {
      ...route,
      id: 'winding',
      grade: { ...ramp, maxRunRise: 2, relief: 5, ascent: 5, switchbacks: 2 },
    },
    { ...route, grade },
  ];
  expect((await request('plan_context')).actions).toContain('plan_routes');
  expect(await request('plan_inspect', { offset: 1, limit: 1 })).toMatchObject({
    city: { routes: [{ id: 'ramp', grade: ramp, start: [0, 64, 0], end: [999, 64, 0] }] },
  });
  const read = await request('plan_routes', { order: 'gentle', limit: 2 });
  expect(read).toMatchObject({
    inspected: 'draft',
    total: 5,
    measured: 4,
    nextOffset: 2,
    routes: [{ id: 'level', classification: '支巷', length: 1000 }, { id: 'winding' }],
  });
  expect(JSON.stringify(read)).not.toContain('"points"');
  expect(await request('plan_routes', { order: 'gentle', offset: 2 })).toMatchObject({
    routes: [
      { id: 'ramp' },
      { id: 'early', evidence: expect.arrayContaining(['未提供连续 8 格高差']) },
      { id: 'no-measurement', classification: '未分级' },
    ],
  });
  expect(await request('plan_routes', { order: 'steep', limit: 1 })).toMatchObject({
    routes: [{ id: 'ramp' }],
  });
  expect(
    await request('plan_routes', { order: 'earthwork', limit: 1, tier: 'lane' }),
  ).toMatchObject({ total: 4, routes: [{ id: 'ramp' }] });
  expect(await request('plan_routes', { tier: 'unspecified' })).toMatchObject({
    total: 1,
    measured: 0,
  });
  expect(await request('plan_routes', { routeId: 'ramp', tier: 'lane' })).toMatchObject({
    total: 1,
    routes: [{ grade: ramp }],
  });
  expect(await request('plan_routes', { routeId: 'ramp', tier: 'path' })).toMatchObject({
    error: { code: 'NOT_BOUND' },
  });
  for (const args of [
    { tier: 'drive' },
    { order: 'constructor' },
    { offset: -1 },
    { limit: 101 },
    { limit: 1.5 },
  ]) {
    expect((await request('plan_routes', args)).error).toMatchObject({ code: 'INVALID_REQUEST' });
  }
  expect((await request('plan_routes', { previewId: 'expired' })).error).toMatchObject({
    code: 'STALE_PREVIEW',
  });
  panel.preview!.city!.streets = Array.from({ length: 101 }, (_, i) => ({
    ...route,
    id: 'lane-' + i,
    grade,
  }));
  const full = await request('plan_routes', { limit: 100 });
  expect(full.routes).toHaveLength(100);
  expect(full.nextOffset).toBe(100);
  expect(new TextEncoder().encode(JSON.stringify(full)).length).toBeLessThan(100_000);
  expect(engine.map).not.toHaveBeenCalled();
  expect(engine.runs).not.toHaveBeenCalled();
  expect(history).toHaveLength(0);
});

// Independent CLI replay of the same Rust map and copy paths. The full transport
// and the real dialog are covered separately by tests/plan-mcp-flow.ts.
const exe = process.env.OWF_PLAN_PREVIEW_EXE;
function native(doc: PlanDocument, copy = false) {
  const result = spawnSync(exe!, copy ? ['--copy'] : [], {
    input: JSON.stringify(doc),
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 48 * 1024 * 1024,
    timeout: 45000,
  });
  if (result.status !== 0) throw Error(result.error?.message ?? result.stderr.slice(0, 256));
  return JSON.parse(result.stdout);
}
it.skipIf(!exe)(
  'matches the Rust city fixture, road and per-lot rework and verifies the Sponge round trip',
  async () => {
    const original = cityExample(true);
    const { request, engine, panel } = setup(true, original);
    engine.map.mockImplementation(async (doc) => parseWorldPlanPreview(native(doc)));
    engine.runs.mockImplementation(async (doc) => native(doc, true) as Runs);
    panel.preview = await engine.map(original);
    const base = await request('plan_preview');
    expect(base.valid).toBe(true);
    expect(base.mapDigest).toBe(await mapDigest(panel.preview));
    expect(base.difference).toMatchObject({ changed: 0 });
    const city = panel.preview.city!;
    expect([city.streets.length, city.lots.length, city.buildings.length]).toEqual([5, 32, 25]);
    const lotId = city.buildings[0]!.lotId;
    const skipped = await request('plan_lot', { lotId, action: 'skip' });
    expect(skipped.valid).toBe(true);
    expect(skipped.city).toMatchObject({
      buildings: city.buildings.length - 1,
      streets: city.streets.length,
      lots: city.lots.length,
    });
    const retry = await request('plan_lot', {
      previewId: skipped.previewId,
      lotId,
      action: 'retry',
    });
    expect(retry.mapDigest).toBe(base.mapDigest);
    expect(retry.blocksDigest).toBe(base.blocksDigest);
    const style = await request('plan_style', { regionId: 1, style: 'oldtown' });
    const manual = cityExample(true);
    manual.city!.zones[0]!.style = 'oldtown';
    expect(style.mapDigest).toEqual(await mapDigest(await engine.map(manual)));
    const road = await request('plan_mainline', {
      streetId: 1,
      width: 5,
      points: [
        [35, -44],
        [35, 44],
      ],
    });
    expect(road.mapDigest).toEqual(await mapDigest(await engine.map(cityExample(true, 'semi'))));
    const locked = cityExample(true);
    const pinned = city.buildings[0]!;
    locked.city!.pins = [
      {
        lotId,
        assetId: pinned.assetId,
        version: pinned.version,
        origin: pinned.origin,
        rotation: pinned.rotation,
      },
    ];
    const retained = setup(true, locked);
    retained.engine.map.mockImplementation(async (doc) => parseWorldPlanPreview(native(doc)));
    retained.engine.runs.mockImplementation(async (doc) => native(doc, true) as Runs);
    retained.panel.preview = await retained.engine.map(locked);
    expect(retained.panel.preview.city!.valid).toBe(true);
    const refused = await retained.request('plan_lot', { lotId, action: 'skip' });
    expect(refused.error).toMatchObject({ message: expect.stringContaining('已锁定') });
    const moved = await retained.request('plan_style', { regionId: 1, style: 'oldtown' });
    expect(moved).toMatchObject({
      valid: false,
      canApply: false,
      city: {
        findings: expect.arrayContaining([expect.objectContaining({ code: 'pinned_building' })]),
      },
    });
    expect(
      (await retained.request('plan_apply', { previewId: moved.previewId, opId: 'moved' })).error,
    ).toMatchObject({ code: 'BLOCKED' });
    expect(retained.history).toHaveLength(0);
    const runs = await engine.runs(original);
    const blocks = unpackWorldPlan(runs);
    const bytes = await encodeSchematic(
      { ...createSchematic({ width: 128, height: runs.height, length: 128 }), offset: runs.offset },
      blocks,
    );
    const decoded = await decodeSchematic(bytes);
    expect(decoded.offset).toEqual(runs.offset);
    expect(decoded.blocks.length).toEqual(blocks.length);
    const key = (b: { x: number; y: number; z: number }) => b.x + 128 * (b.z + 128 * b.y);
    const positions = new Map(blocks.map((b) => [key(b), b.state]));
    expect(decoded.blocks.every((b) => positions.get(key(b)) === b.state)).toBe(true);
    console.info('Rust and MCP city replay', {
      lots: city.lots.length,
      buildings: city.buildings.length,
      streets: city.streets.length,
      blueprintBlocks: blocks.length,
      skipped: skipped.difference,
      style: style.difference,
      styleValid: style.valid,
      roadValid: road.valid,
      road: road.difference,
    });
  },
  180000,
);

// Run against the primary engine and the exact headless contract without any cloud provider.
it.skipIf(!exe).each(['waterfront', 'hillside'] as const)(
  'checks %s sites against the same native town preset, including actual entry links',
  async (style) => {
    const expected = townExample(style);
    expect(expected).toMatchObject({
      seed: 1898,
      city: {
        width: 5,
        mode: 'auto',
        streets: [],
        zones: [{ style, landmarks: true, spacing: 28, lotWidth: 8, depth: 9 }],
      },
    });
    const doc = structuredClone(expected);
    doc.city!.zones[0]!.landmarks = false;
    const { request, engine, panel, history } = setup(true, doc);
    engine.map.mockImplementation(async (recipe) => parseWorldPlanPreview(native(recipe)));
    engine.runs.mockImplementation(async (recipe) => native(recipe, true) as Runs);
    panel.preview = await engine.map(doc);
    expect(panel.preview.city?.places ?? []).toEqual([]);
    const manual = await engine.map(expected);
    const generated = manual.city!;
    expect(generated.valid).toBe(true);
    const proposal = await request('plan_style', { regionId: 1, style, landmarks: true });
    expect(proposal).toMatchObject({
      valid: true,
      canApply: true,
      mapDigest: await mapDigest(manual),
    });
    expect(engine.map.mock.calls.at(-1)?.[0]).toEqual(expected);
    expect((proposal.difference as { changed: number }).changed).toBeGreaterThan(0);
    const previewId = proposal.previewId;
    const roads = await request('plan_routes', { previewId, limit: 100 });
    expect(roads).toMatchObject({
      inspected: previewId,
      total: generated.streets.length,
      measured: generated.streets.length,
    });
    expect(generated.streets.map((s) => s.tier)).toContain('main');
    for (const [index, street] of generated.streets.entries()) {
      const ys = street.points.map((p) => p[1]);
      const steps = ys.slice(1).map((y, i) => y - ys[i]!);
      const rises = ys.map((y, i) =>
        Math.max(...ys.slice(Math.max(i - 8, 0), i + 1).map((h) => Math.abs(y - h))),
      );
      expect((roads.routes as unknown[])[index]).toMatchObject({
        id: street.id,
        start: street.points[0],
        end: street.points.at(-1),
        length: street.points.length,
        grade: {
          ...street.grade,
          relief: Math.max(...ys) - Math.min(...ys),
          maxStep: Math.max(0, ...steps.map(Math.abs)),
          ascent: steps.reduce((sum, d) => sum + Math.max(d, 0), 0),
          descent: steps.reduce((sum, d) => sum + Math.max(-d, 0), 0),
          maxRunRise: Math.max(...rises),
        },
      });
      expect(street.grade!.maxStep).toBeLessThanOrEqual(1);
      expect(street.grade!.maxCut).toBeLessThanOrEqual(4);
      expect(street.grade!.maxFill).toBeLessThanOrEqual(4);
    }
    const enabled = generated.places ?? [];
    expect(enabled.map((p) => p.kind).sort()).toEqual(
      style === 'waterfront' ? ['fishMarket', 'pier', 'tavern'] : ['lookout', 'tavern'],
    );
    expect(generated.streets.map((s) => s.tier)).toContain('lane');
    expect(generated.streets.map((s) => s.tier)).toContain('path');
    expect(generated.buildings.length).toBeGreaterThan(0);
    // Profile-aware roads can leave parcels without a safe fit. Account for every
    // lot and independently check every placed doorway against the road mask.
    const byLot = new Map(generated.buildings.map((b) => [b.lotId, b]));
    expect(byLot.size).toBe(generated.buildings.length);
    const seen = new Set<string>();
    for (const parcel of generated.lots) {
      const built = byLot.get(parcel.id);
      const details = await request('plan_places', { previewId, lotId: parcel.id });
      if (!built) {
        expect(parcel.reason.trim()).not.toBe('');
        expect(parcel.reason).not.toBe('已跳过');
        expect(details).toMatchObject({
          total: 0,
          lot: {
            occupancy: 'unplaced',
            building: undefined,
            omitted: false,
            reason: parcel.reason,
          },
        });
        continue;
      }
      expect(seen.has(parcel.id)).toBe(false);
      seen.add(parcel.id);
      expect(parcel.reason).toBe('');
      const [x, , z] = built.path.at(-1)!;
      expect(generated.roadCells).toContainEqual([x, z]);
      expect(details).toMatchObject({
        lot: {
          occupancy: 'built',
          omitted: false,
          building: { endsOnRoad: true, entrance: built.entrance },
        },
      });
    }
    expect(seen.size).toBe(generated.buildings.length);
    const bound = expected.city!.assets;
    expect(
      generated.buildings.some((b) =>
        bound.some((a) => a.id === b.assetId && a.version === b.version),
      ),
    ).toBe(true);
    const inn = await request('plan_places', { previewId, kind: 'tavern' });
    expect(inn.places).toMatchObject([
      {
        lot: {
          building: { source: 'builtin', assetId: 'owf-tavern', version: 1, endsOnRoad: true },
        },
      },
    ]);
    const target = style === 'waterfront' ? 'fishMarket' : 'lookout';
    const site = enabled.find((p) => p.kind === target)!;
    expect(site).toBeDefined();
    const lot = generated.lots.find((l) => l.id === site.lotId)!;
    const instance = generated.buildings.find((b) => b.lotId === lot.id)!;
    const assetId = style === 'waterfront' ? 'owf-fish-market' : 'owf-lookout';
    expect(instance).toMatchObject({ assetId, version: 1 });
    expect(instance.path.length).toBeGreaterThan(0);
    const [x, , z] = instance.path.at(-1)!;
    expect(generated.roadCells).toContainEqual([x, z]);
    const sites = await request('plan_places', {
      previewId,
      regionId: 1,
      kind: target,
      lotId: lot.id,
    });
    expect(sites).toMatchObject({
      total: 1,
      places: [
        {
          kind: target,
          regionId: 1,
          at: site.at,
          lot: {
            building: {
              assetId,
              version: 1,
              source: 'builtin',
              entrance: instance.entrance,
              endsOnRoad: true,
            },
          },
        },
      ],
    });
    expect(await request('plan_asset', { previewId, assetId, version: 1 })).toMatchObject({
      source: 'builtin',
      sites: expect.arrayContaining([expect.objectContaining({ lotId: lot.id, places: [target] })]),
    });
    if (style === 'waterfront') {
      expect(enabled.some((p) => p.kind === 'pier')).toBe(true);
      expect(generated.streets.some((s) => s.tier === 'pier')).toBe(true);
      expect(sites.places).toMatchObject([
        { pierDistance: expect.any(Number), waterDistance: expect.any(Number) },
      ]);
    }
    expect(generated.streets.some((s) => s.tier === 'main')).toBe(true);
    const skipped = await request('plan_lot', { previewId, lotId: lot.id, action: 'skip' });
    expect(skipped.valid).toBe(true);
    expect(
      await request('plan_places', { previewId: skipped.previewId, lotId: lot.id }),
    ).toMatchObject({ total: 0, lot: { omitted: true } });
    const retry = await request('plan_lot', {
      previewId: skipped.previewId,
      lotId: lot.id,
      action: 'retry',
    });
    expect(retry.mapDigest).toEqual(proposal.mapDigest);
    expect(retry.blocksDigest).toEqual(proposal.blocksDigest);
    expect(history).toHaveLength(0);
    expect(panel.doc.city!.assets).toEqual(expected.city!.assets);
    // An automatic site may be pinned manually. Neither explicit omission nor
    // disabling its whole category can silently move or delete that placement.
    const locked = structuredClone(expected);
    const { origin, rotation } = instance;
    locked.city!.pins = [{ lotId: lot.id, assetId, version: 1, origin, rotation }];
    panel.doc = locked;
    panel.preview = await engine.map(locked);
    expect(panel.preview.city?.valid).toBe(true);
    const { revision } = await request('plan_context');
    const refused = await request('plan_lot', { revision, lotId: lot.id, action: 'skip' });
    expect(refused.error).toMatchObject({ message: expect.stringContaining('已锁定') });
    const blocked = await request('plan_style', { revision, regionId: 1, style, landmarks: false });
    expect(blocked).toMatchObject({
      valid: false,
      canApply: false,
      city: {
        findings: expect.arrayContaining([expect.objectContaining({ code: 'pinned_building' })]),
      },
    });
    const apply = await request('plan_apply', {
      revision,
      previewId: blocked.previewId,
      opId: 'remove-site',
    });
    expect(apply.error).toMatchObject({ code: 'BLOCKED' });
    expect(history).toHaveLength(0);
    expect(panel.doc).toBe(locked);
    console.info('Native town comparison', {
      style,
      streets: generated.streets.length,
      lots: generated.lots.length,
      buildings: generated.buildings.length,
      unplaced: generated.lots.filter((l) => l.reason).map((l) => l.reason),
      places: enabled.map((p) => p.kind),
      difference: proposal.difference,
    });
  },
  180_000,
);
