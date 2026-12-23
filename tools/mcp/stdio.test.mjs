import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';

const bin = resolve(
  process.env.CARGO_TARGET_DIR ?? 'target',
  'debug/examples/building_mcp' + (process.platform === 'win32' ? '.exe' : ''),
);
const sample = JSON.parse(
  readFileSync(new URL('../../contracts/building-request.example.json', import.meta.url)),
);
const init = {
  protocolVersion: '2025-11-25',
  capabilities: {},
  clientInfo: { name: 'test', version: '1' },
};
async function withHost(args, run) {
  const child = spawn(bin, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const exit = once(child, 'exit');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await lines.next()).value);
  const send = (msg) =>
    child.stdin.write((typeof msg === 'string' ? msg : JSON.stringify(msg)) + '\n');
  let counter = 0;
  async function rpc(method, params = {}) {
    const id = ++counter;
    send({ jsonrpc: '2.0', id, method, params });
    const r = await read();
    assert.equal(r.id, id);
    return r;
  }
  async function call(name, args = {}) {
    const r = await rpc('tools/call', { name, arguments: args });
    assert.equal(r.result.isError, !!r.result.structuredContent.error);
    return r.result.structuredContent;
  }
  try {
    assert.equal((await rpc('tools/list')).error.code, -32002);
    assert.equal((await rpc('initialize', init)).result.protocolVersion, init.protocolVersion);
    assert.equal((await rpc('tools/list')).error.code, -32002);
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.equal((await rpc('tools/list')).result.tools.length, 4);
    await run({ call, rpc, send, read });
  } finally {
    child.stdin.end();
    assert.equal((await exit)[0], 0);
  }
}
const preview = 'building_preview',
  commit = 'building_commit',
  cancel = 'building_cancel',
  context = 'building_context';
const op = sample.operations[0];
const point = (x, y, z) => ({ ...op, min: [x, y, z], max: [x, y, z] });
test(
  'bounded framing, session isolation, host scope and atomic previews',
  { timeout: 20000 },
  async () => {
    await withHost([], async ({ call, rpc, read, send }) => {
      send('{');
      assert.equal((await read()).error.code, -32700);
      send('x'.repeat(270000));
      assert.equal((await read()).error.code, -32600);
      assert.equal((await rpc('tools/call', {})).error.code, -32602);
      assert.equal((await rpc('tools/call', { name: 'approve' })).error.code, -32602);
      for (const [change, code] of [
        [{ baseRevision: 1 }, 'STALE_REVISION'],
        [{ token: 5 }, 'INVALID_REQUEST'],
        [{ operations: [op, point(-16, 64, 1)] }, 'PROTECTED'],
        [{ operations: [op, point(-13, 65, 1)] }, 'OUT_OF_SCOPE'],
        [{ operations: [op, { ...op, block: { id: 'minecraft:stone' } }] }, 'CONFLICT'],
        [{ operations: Array(257).fill(op) }, 'INVALID_REQUEST'],
      ]) {
        assert.equal((await call(preview, { ...sample, ...change })).error.code, code);
        assert.equal((await call(context)).pending, 0);
      }
      const req = { ...sample, operations: [op, op, point(-17, 65, 1)] };
      const p = await call(preview, req);
      assert.equal(p.changed, 2);
      assert.deepEqual(await call(preview, req), p);
      assert.equal((await call(preview, sample)).error.code, 'OP_ID_CONFLICT');
      assert.equal((await call(preview, { ...sample, requestId: 'racing' })).error.code, 'BUSY');
      assert.equal(
        (await call(commit, { previewId: p.previewId, opId: 'x' })).error.code,
        'APPROVAL_REQUIRED',
      );
      assert.equal((await call(cancel, { previewId: p.previewId })).revision, 0);
      assert.equal((await call(preview, req)).error.code, 'STALE_CONTEXT');
    });
  },
);
test(
  'independent review binds the exact preview; commit is idempotent',
  { timeout: 20000 },
  async () => {
    const temp = mkdtempSync(join(tmpdir(), 'owf-review-'));
    const dir = join(temp, '审批 目录');
    try {
      await withHost(['--review-dir', dir], async ({ call }) => {
        const p = await call(preview, sample);
        assert.equal(p.changed, 1);
        const confirm = { previewId: p.previewId, opId: 'click1' };
        assert.equal((await call(commit, confirm)).error.code, 'APPROVAL_REQUIRED');
        const review = spawnSync(process.execPath, ['tools/mcp/review.mjs', dir, p.previewId], {
          input: p.previewId + '\n',
          windowsHide: true,
        });
        assert.equal(review.status, 0, review.stderr.toString());
        const receipt = await call(commit, confirm);
        assert.equal(receipt.revision, 1);
        assert.equal(receipt.changed, 1);
        assert.deepEqual(await call(commit, confirm), receipt);
        assert.equal((await call(commit, { ...confirm, opId: 'new' })).error.code, 'STALE_CONTEXT');
        assert.equal(
          (await call(commit, { ...confirm, previewId: 'wrong' })).error.code,
          'OP_ID_CONFLICT',
        );
        assert.equal((await call(context)).revision, 1);
        const next = await call(preview, {
          ...sample,
          baseRevision: 1,
          requestId: 'second',
          operations: [point(-17, 65, 0)],
        });
        writeFileSync(
          join(dir, next.previewId + '.approved'),
          readFileSync(join(dir, p.previewId + '.approved')),
        );
        assert.equal(
          (await call(commit, { previewId: next.previewId, opId: 'click2' })).error.code,
          'APPROVAL_REQUIRED',
        );
      });
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  },
);
test('expired previews cannot be committed', { timeout: 20000 }, async () => {
  await withHost(['--ttl-ms', '20'], async ({ call }) => {
    const p = await call(preview, sample);
    await wait(50);
    assert.equal(
      (await call(commit, { previewId: p.previewId, opId: 'too-late' })).error.code,
      'STALE_CONTEXT',
    );
    const s = await call(context);
    assert.equal(s.pending, 0);
    assert.equal(s.revision, 0);
  });
});
// During integration these imports resolve from the merged planning branch.
if (process.env.OWF_TEST_BUILDING === '1') {
  test(
    'all three offline planner samples reach the real Rust session',
    { timeout: 20000 },
    async () => {
      const { BUILDING_SAMPLES } = await import('../building/samples.mjs');
      const { planBuildingCandidate } = await import('../building/planner.mjs');
      assert.equal(Object.keys(BUILDING_SAMPLES).length, 3);
      for (const [id, source] of Object.entries(BUILDING_SAMPLES)) {
        const result = planBuildingCandidate(source);
        assert.ok(result.ok);
        if (id === sample.requestId) assert.deepEqual(result.candidate, sample);
        await withHost([], async ({ call }) => {
          const p = await call(preview, result.candidate);
          assert.ok(p.changed > 0, JSON.stringify(p));
          assert.equal((await call(cancel, { previewId: p.previewId })).revision, 0);
        });
      }
    },
  );
}
