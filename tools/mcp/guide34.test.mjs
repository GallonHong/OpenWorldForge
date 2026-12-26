import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { guidedCall, guidedTools } from './guide34.mjs';
const spec = JSON.parse(readFileSync(new URL('./extraction34-tools.json', import.meta.url)));
const tools = Object.entries(spec).map(([name, { args }]) => ({
  name,
  inputSchema: {
    properties: args,
    required: Object.keys(args).filter((k) => !args[k].endsWith('?')),
  },
}));
const candidates = [
  { id: 'p0_0', name: '建筑 1', kind: 'building', ready: true },
  { id: 'p0_1', name: '首层单元 1', kind: 'unit', ready: true },
  { id: 'p0_2', name: '首层单元 2', kind: 'unit', ready: false, reasons: ['分界待核'] },
  { id: 'p0_3', name: '首层单元 3', kind: 'unit', ready: true, saved: true },
  { id: 'p0_10', name: '首层单元 10', kind: 'unit', ready: true },
];
const seen = [];
const call = async (name, input) => {
  seen.push({ name, input });
  assert.equal(name, 'list_candidates', '帮助查询绝不触发写入');
  return { batchId: 'local.123', revision: 15, candidates, total: 39, nextOffset: 25 };
};
const help = (query) => guidedCall('owf_help', { query }, tools, call);
test('area survey uses world coordinates, never guesses a building or a write', async () => {
  const { actions } = await help('调研街区道路与水岸 X=-32 Z=24');
  assert.deepEqual(
    actions.map((a) => a.arguments),
    [
      { action: 'survey_area', input: { crossX: -32, crossZ: 24 } },
      { action: 'capture_slice', input: { view: 'top' } },
    ],
  );
});
test('tool discovery supplies current grant and exact eligible targets without writing', async () => {
  for (const query of ['把这排店铺加入素材库', '把商铺入库', 'store shops']) {
    const { actions } = await help(query);
    const pick = actions[0];
    assert.equal(pick.arguments.action, 'store_candidates');
    assert.deepEqual(pick.needs, []);
    assert.deepEqual(pick.arguments.input.candidateIds, ['p0_1', 'p0_10']);
    assert.equal(pick.arguments.input.batchId, 'local.123');
    assert.equal(pick.arguments.input.revision, 15);
  }
  for (const query of ['只保存首层单元 10', '保存 p0_10']) {
    const { actions } = await help(query);
    assert.deepEqual(actions[0].arguments.input.candidateIds, ['p0_10']);
  }
});
test('guided profile has two tools, safe discovery and pagination; classic also exposes direct tools', async () => {
  const previous = process.env.OWF_MCP_MODE;
  try {
    delete process.env.OWF_MCP_MODE;
    assert.deepEqual(
      guidedTools(tools).map((t) => t.name),
      ['owf_help', 'owf_run'],
    );
    const { actions, more } = await help('只看商铺，不要入库');
    assert.ok(actions.every((a) => a.arguments.action === 'list_candidates'));
    assert.equal(more.arguments.offset, 25);
    await guidedCall(more.tool, more.arguments, tools, call);
    assert.equal(seen.at(-1).input.offset, 25);
    process.env.OWF_MCP_MODE = 'classic';
    assert.equal(guidedTools(tools).length, tools.length + 2);
  } finally {
    if (previous === undefined) delete process.env.OWF_MCP_MODE;
    else process.env.OWF_MCP_MODE = previous;
  }
});
test('invalid dispatch and missing arguments give the model a recovery path', async () => {
  for (const action of ['bogus', '__proto__', 'store_candidates']) {
    const err = await guidedCall('owf_run', { action }, tools, () =>
      assert.fail('should not call'),
    );
    assert.equal(err.error.code, 'guide_input');
    assert.equal(err.next.tool, 'owf_help');
  }
});

test('P0 respects action-scoped negatives, Unicode and paired section parameters', async () => {
  assert.equal((await help('识别建筑')).actions[0].arguments.action, 'scan_region');
  const chained = await help('先识别店铺，再入库');
  assert.equal(chained.actions[0].arguments.action, 'scan_region');
  assert.ok(!chained.actions.some((a) => a.arguments.action === 'store_candidates'));
  assert.ok(
    (await help('把前两家店铺入库')).actions[0].needs.some((n) => n.field === 'candidateIds'),
  );
  assert.equal((await help('分别保存店铺')).actions[0].arguments.action, 'store_candidates');
  const split = await help('重新分割前两家，不要入库');
  assert.equal(split.actions[0].arguments.action, 'select_by_seeds');
  assert.ok(split.actions[0].needs.some((n) => n.field === 'candidateId'));
  assert.ok(!split.actions.some((a) => a.arguments.action === 'store_candidates'));
  const status = await help('别撤销，只查状态');
  assert.equal(status.actions[0].arguments.action, 'get_batch');
  assert.ok(!status.actions.some((a) => a.arguments.action === 'undo_batch'));
  const pic = await help('取图 Ｙ＝－６４');
  assert.deepEqual(pic.actions[0].arguments, {
    action: 'capture_slice',
    input: { view: 'top', axis: 'Y', level: -64 },
  });
  assert.ok(pic.actions[0].options.axis.includes('Z'));
  for (const input of [
    { view: 'top', axis: 'X' },
    { view: 'top', level: 17 },
  ]) {
    const r = await guidedCall('owf_run', { action: 'capture_slice', input }, tools, () =>
      assert.fail('no partial plane'),
    );
    assert.match(r.error.message, /axis.*level/);
  }
});
test('P0 does not include shared spaces or intermediate partitions in shop batches', async () => {
  const result = await guidedCall('owf_help', { query: '店铺入库' }, tools, async () => ({
    batchId: 'test',
    revision: 2,
    total: 3,
    leafTotal: 2,
    candidates: [
      { id: 'a', kind: 'unit', ready: true, leaf: false },
      { id: 'b', kind: 'unit', ready: true, leaf: true, count: 210 },
      { id: 'c', kind: 'space', ready: true, leaf: true },
    ],
  }));
  assert.deepEqual(result.actions[0].arguments.input.candidateIds, ['b']);
  assert.equal(result.leafTotal, 2);
  assert.equal(result.candidates[1].count, 210);
  for (const q of ['商铺入库，除了 p0_1', '把 p0_99 店铺入库']) {
    assert.ok((await help(q)).actions[0].needs.some((n) => n.field === 'candidateIds'));
  }
});

test('mask help keeps review read-only and only targets editable, explicit IDs', async () => {
  const rows = [
    ...candidates,
    { id: 'p1_0', kind: 'unit', ready: false, mask: { editable: true } },
    { id: 'p2_0', kind: 'unit', ready: true, mask: { editable: false } },
  ];
  const query = async (query) =>
    (
      await guidedCall('owf_help', { query }, tools, async (name) => {
        assert.equal(name, 'list_candidates');
        return { batchId: 'demo', revision: 3, candidates: rows };
      })
    ).actions;
  const create = (await query('新建三维蒙版，正负点和共享点'))[0];
  assert.equal(create.arguments.action, 'guide_mask');
  assert.deepEqual(
    create.needs.map((n) => n.field),
    ['positive'],
  );
  assert.equal(create.arguments.input.candidateId, undefined);
  assert.equal((await query('细化蒙版 p1_0'))[0].arguments.input.candidateId, 'p1_0');
  for (const q of ['细化蒙版', '细化蒙版 p2_0', '细化蒙版 p0_1']) {
    assert.ok((await query(q))[0].needs.some((n) => n.field === 'candidateId'));
  }
  const inspect = await query('查看蒙版 p1_0 的共享点');
  assert.deepEqual(inspect[0].arguments, {
    action: 'inspect_candidate',
    input: { candidateId: 'p1_0' },
  });
  assert.ok(
    inspect.every((s) => ['inspect_candidate', 'list_candidates'].includes(s.arguments.action)),
  );
  assert.deepEqual((await query('商铺入库'))[0].arguments.input.candidateIds, ['p0_1', 'p0_10']);
  assert.deepEqual((await query('保存 p2_0'))[0].arguments.input.candidateIds, ['p2_0']);
});

test('numbered discovery keeps the source target and editable mask separate', async () => {
  const rows = [
    ...candidates,
    { id: 'p1_0', kind: 'unit', ready: false, mask: { editable: true } },
    { id: 'p2_0', kind: 'unit', ready: true, mask: { editable: false } },
  ];
  const find = async (query) =>
    (
      await guidedCall('owf_help', { query }, tools, async (name) => {
        assert.equal(name, 'list_candidates');
        return { batchId: 'bound', revision: 6, candidates: rows };
      })
    ).actions[0];
  assert.deepEqual((await find('observe')).arguments, { action: 'observe', input: {} });
  for (const query of ['观察 p0_99', 'point p0_1 p0_2', 'observe p1_0']) {
    const unresolved = await find(query);
    assert.equal(unresolved.arguments.input.targetId, undefined);
    assert.ok(unresolved.needs.some((n) => n.field === 'targetId'));
  }
  assert.equal((await find('point 目标：p0_1')).arguments.input.targetId, 'p0_1');
  assert.deepEqual((await find('观察 p0_1 顶视图 Ｙ＝－６４')).arguments, {
    action: 'observe',
    input: { view: 'top', targetId: 'p0_1', axis: 'Y', level: -64 },
  });
  const fresh = await find('按编号分割 p0_1');
  assert.equal(fresh.arguments.action, 'point');
  assert.equal(fresh.arguments.input.targetId, 'p0_1');
  assert.equal(fresh.arguments.input.candidateId, undefined);
  assert.equal(fresh.arguments.input.batchId, 'bound');
  assert.equal(fresh.arguments.input.revision, 6);
  assert.ok(fresh.arguments.input.opId);
  assert.deepEqual(
    fresh.needs.map((n) => n.field),
    ['positive'],
  );
  assert.match(fresh.options.autoFill, /64/);
  const refine = await find('point p1_0 p0_10');
  assert.equal(refine.arguments.input.targetId, 'p0_10');
  assert.equal(refine.arguments.input.candidateId, 'p1_0');
  assert.ok((await find('point p2_0')).needs.some((n) => n.field === 'candidateId'));
  assert.deepEqual((await find('复核蒙版 p1_0 与 p0_1 右视图')).arguments, {
    action: 'review',
    input: { candidateId: 'p1_0', targetId: 'p0_1', view: 'right' },
  });
  assert.deepEqual(
    (await find('review')).needs.map((n) => n.field),
    ['candidateId'],
  );
  for (const q of ['不要按编号分割，只查进度', 'checkpoint', '只查看编号图，禁止自动补点']) {
    assert.notEqual((await find(q)).arguments.action, 'point');
  }
  const invalid = await guidedCall(
    'owf_run',
    { action: 'observe', input: { axis: 'X' } },
    tools,
    () => assert.fail('invalid slice was forwarded'),
  );
  assert.equal(invalid.next.arguments.query, 'observe');
});
