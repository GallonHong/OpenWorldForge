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
