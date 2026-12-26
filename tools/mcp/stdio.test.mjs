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

test(
  'Riverbend stdio host uses the editor, rejects edits outside its recipe and requires local approval',
  { timeout: 30000 },
  async () => {
    await import('../district-scenarios/verifier.mjs');
    const { riverbendInput } = await import('../../packages/client/src/riverbend.ts');
    const { districtView, validDistrict } = await import('../../packages/client/src/district.ts');
    const { evaluateRiverbendSwitch } =
      await import('../../packages/client/src/district-scenarios/template.ts');
    const expected = evaluateRiverbendSwitch('modern', { trigger: 'mcp_request', order: 'whole' });
    const args = JSON.parse(
      readFileSync(
        new URL('../../contracts/district-request.example.json', import.meta.url),
        'utf8',
      ),
    );
    const tmp = mkdtempSync(join(tmpdir(), 'owf-riverbend-'));
    const review = join(tmp, 'review'),
      source = join(tmp, 'scene.ows');
    const { bytes } = await riverbendInput();
    writeFileSync(source, bytes, { flag: 'wx' });
    try {
      await withHost(
        ['--riverbend-frame', source, '--review-dir', review],
        async ({ rpc, call }) => {
          assert.deepEqual(
            (await rpc('tools/list')).result.tools.map((t) => t.name),
            ['district_context', 'district_preview', 'district_cancel', 'district_commit'],
          );
          assert.equal(
            (await rpc('tools/call', { name: 'building_preview', arguments: sample })).error.code,
            -32602,
          );
          assert.equal((await call('district_context')).revision, 0);
          for (const invalid of [
            { path: 'invalid' },
            { baseRevision: 1 },
            { dependencyRevision: 2 },
            { maxChangedCells: 226 },
            { road: {} },
          ]) {
            assert.ok((await call('district_preview', { ...args, ...invalid })).error);
            assert.equal((await call('district_context')).pending, 0);
          }
          const p = await call('district_preview', args);
          assert.equal(p.changed, 227, JSON.stringify(p.error));
          assert.ok(validDistrict(p.district));
          assert.equal(p.district.trigger, 'mcp_request');
          const view = districtView(p.district, 1);
          assert.equal(view.canonicalDigest, expected.canonicalDigest);
          assert.deepEqual(view.pageDiffs, expected.pageDiffs);
          assert.equal(view.deduplicatedCount, 11);
          assert.equal((await call('district_cancel', { previewId: p.previewId })).revision, 0);
          const next = await call('district_preview', {
            ...args,
            requestId: 'retry',
            order: 'reverse',
          });
          assert.deepEqual(next.district.writes, p.district.writes);
          const commit = { opId: 'approved-riverbend', previewId: next.previewId };
          assert.equal((await call('district_commit', commit)).error.code, 'APPROVAL_REQUIRED');
          const check = spawnSync(
            process.execPath,
            ['tools/mcp/review.mjs', review, next.previewId],
            { input: next.previewId + '\n', windowsHide: true },
          );
          assert.equal(check.status, 0, check.stderr.toString());
          const result = await call('district_commit', commit);
          assert.equal(result.revision, 1);
          assert.equal(result.changed, 227);
          assert.deepEqual(await call('district_commit', commit), result);
          assert.ok((await call('district_preview', { ...args, requestId: 'stale' })).error);
          const back = await call('district_preview', {
            ...args,
            requestId: 'rollback',
            baseRevision: 1,
            dependencyRevision: 2,
            preset: 'victorian_harbor',
          });
          assert.equal(back.changed, 227);
          assert.deepEqual(readFileSync(source), Buffer.from(bytes));
        },
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  },
);
