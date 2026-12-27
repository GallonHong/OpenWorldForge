import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { withMcp34 } from '../../tests/mcp34-driver.ts';

const entry = fileURLToPath(new URL('./extraction34.mjs', import.meta.url));
const secret = randomBytes(32).toString('hex');
const init = {
  protocolVersion: '2025-11-25',
  capabilities: {},
  clientInfo: { name: 'fixture', version: '1' },
};
const _meta = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
};
const snapshot = {
  batchId: 'test-batch',
  revision: 7,
  total: 1,
  candidates: [{ id: 'shop-A', ready: true, kind: 'unit', name: 'A' }],
};

async function fixture(run, receive) {
  const received = [];
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    const lines = createInterface({ input: socket });
    lines.once('line', (line) => {
      const { token, name, args } = JSON.parse(line);
      if (token !== secret) return socket.end(JSON.stringify({ error: { code: 'DENIED' } }) + '\n');
      received.push({ name, args });
      if (receive) return receive(socket, name);
      socket.end(JSON.stringify(name === 'list_candidates' ? snapshot : { name, args }) + '\n');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await run(server.address().port, received);
  } finally {
    for (const socket of sockets) socket.destroy();
    server.close();
  }
}
async function raw(port, run, mode = 'classic') {
  const child = spawn(process.execPath, [entry], {
    windowsHide: true,
    env: {
      ...process.env,
      OWF_MCP_PORT: String(port),
      OWF_MCP_TOKEN: secret,
      OWF_MCP_MODE: mode ?? undefined,
    },
  });
  const exit = once(child, 'exit');
  const reader = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = (msg) =>
    child.stdin.write(
      (typeof msg === 'string' ? msg : JSON.stringify({ jsonrpc: '2.0', ...msg })) + '\n',
    );
  const read = async () => {
    const { value } = await reader.next();
    assert.ok(value && !value.includes(secret));
    return JSON.parse(value);
  };
  let id = 0;
  const rpc = async (method, params = {}) => {
    send({ id: ++id, method, params });
    const response = await read();
    assert.equal(response.id, id);
    return response;
  };
  try {
    await run({ rpc, read, send });
  } finally {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 1500);
    try {
      assert.equal((await exit)[0], 0);
    } finally {
      clearTimeout(timer);
    }
  }
}

test('classic tool calls and guided dispatch use identical bounded extraction arguments', async () => {
  await fixture(async (port, received) => {
    const args = {
      opId: 'test-store',
      batchId: snapshot.batchId,
      revision: 7,
      candidateIds: ['shop-A'],
    };
    await withMcp34(port, secret, async (c) => {
      const names = await c.list();
      assert.equal(names.length, 20);
      assert.ok(names.includes('survey_area'));
      assert.ok(['observe', 'point', 'review'].every((name) => names.includes(name)));
      assert.ok(names.includes('guide_mask'));
      assert.ok(names.includes('owf_help') && names.includes('store_candidates'));
      assert.deepEqual(await c.call('list_candidates'), snapshot);
      for (const invalid of [
        { ...args, path: 'test' },
        { ...args, revision: undefined },
        { ...args, batchId: undefined },
        { ...args, candidateIds: ['../file'] },
      ])
        assert.equal((await c.call('store_candidates', invalid)).error.code, 'INVALID_REQUEST');
      await c.call('store_candidates', args);
    });
    await withMcp34(
      port,
      secret,
      async (c) => {
        assert.deepEqual(await c.list(), ['owf_help', 'owf_run']);
        await assert.rejects(c.call('store_candidates', args), /32602/);
        const help = await c.call('owf_help', { query: '商铺入库' });
        assert.equal(help.revision, 7);
        assert.ok(help.actions.some((t) => t.arguments.action === 'store_candidates'));
        const r = await c.call('owf_run', { action: 'store_candidates', input: args });
        assert.deepEqual(r, { name: 'store_candidates', args });
        assert.ok((await c.call('owf_run', { action: 'voxel_edit', input: {} })).error);
      },
      'guided',
    );
    assert.deepEqual(
      received.map((r) => r.name),
      ['list_candidates', 'store_candidates', 'list_candidates', 'store_candidates'],
    );
    assert.deepEqual(received[1], received[3]);
    await withMcp34(port, '0'.repeat(64), async (c) =>
      assert.equal((await c.call('list_candidates')).error.code, 'DENIED'),
    );
  });
});

test('protocol versions, bounded frames, closed tool list and image results', async () => {
  await fixture(
    async (port) =>
      raw(port, async ({ rpc, read, send }) => {
        assert.equal((await rpc('tools/list')).error.code, -32002);
        assert.equal((await rpc('server/discover')).error.code, -32602);
        const discovery = await rpc('server/discover', { _meta });
        assert.deepEqual(discovery.result.supportedVersions, ['2026-07-28']);
        assert.equal(discovery.result.resultType, 'complete');
        const tools = (await rpc('tools/list', { _meta })).result.tools;
        assert.equal(tools.length, 20);
        const fields = tools.find((t) => t.name === 'point').inputSchema.properties;
        for (const key of ['positive', 'negative', 'shared']) {
          assert.deepEqual(fields[key].items, { type: 'integer', minimum: 1, maximum: 1_000_000 });
        }
        assert.equal(fields.positive.maxItems, 64);
        assert.equal(fields.autoFill.maximum, 64);
        assert.equal((await rpc('tools/list')).error.code, -32002);
        assert.equal((await rpc('initialize', init)).result.protocolVersion, init.protocolVersion);
        send({ method: 'notifications/initialized' });
        send('x'.repeat(256 * 1024));
        assert.equal((await read()).error.code, -32600);
        assert.equal((await rpc('tools/call', { name: 'building_commit' })).error.code, -32602);
        const call = await rpc('tools/call', { name: 'capture_slice', arguments: { view: 'top' } });
        assert.deepEqual(call.result.content[1], {
          type: 'image',
          data: 'YWJj',
          mimeType: 'image/png',
        });
        assert.deepEqual(call.result.structuredContent, { frameId: 'f1' });
      }),
    (socket) => socket.end('{"pngBase64":"YWJj","frameId":"f1"}\n'),
  );
});

test(
  'cancelling a live request closes its socket and subsequent status queries still work',
  { timeout: 8000 },
  async () => {
    let accepted, closed;
    const started = new Promise((resolve) => {
      accepted = resolve;
    });
    const ended = new Promise((resolve) => {
      closed = resolve;
    });
    await fixture(
      async (port) =>
        raw(port, async ({ rpc, send }) => {
          send({
            id: 'cancel-me',
            method: 'tools/call',
            params: {
              _meta,
              name: 'scan_region',
              arguments: { batchId: snapshot.batchId, revision: 7, opId: 'scan' },
            },
          });
          await started;
          send({ method: 'notifications/cancelled', params: { requestId: 'cancel-me' } });
          await ended;
          const reply = await rpc('tools/call', { _meta, name: 'get_batch', arguments: {} });
          assert.equal(reply.result.structuredContent.revision, 7);
        }),
      (socket, name) => {
        if (name === 'scan_region') {
          socket.once('close', closed);
          accepted();
        } else socket.end('{"revision":7}\n');
      },
    );
  },
);

test('unset mode exposes guided tools only and a write must reference its batch', async () => {
  await fixture(async (port, received) => {
    await raw(
      port,
      async ({ rpc }) => {
        const list = await rpc('tools/list', { _meta });
        assert.deepEqual(
          list.result.tools.map((t) => t.name),
          ['owf_help', 'owf_run'],
        );
        const help = await rpc('tools/call', {
          _meta,
          name: 'owf_help',
          arguments: { query: '商铺入库' },
        });
        const action = help.result.structuredContent.actions.find(
          (t) => t.arguments.action === 'store_candidates',
        ).arguments;
        assert.equal(action.input.batchId, snapshot.batchId);
        delete action.input.batchId;
        const reply = await rpc('tools/call', { _meta, name: 'owf_run', arguments: action });
        assert.equal(reply.result.isError, true);
        assert.deepEqual(
          received.map((r) => r.name),
          ['list_candidates'],
        );
      },
      null,
    );
  });
});

test('guided mask validation checks signed XYZ pins across roles before dispatch', async () => {
  await fixture(async (port, received) => {
    await withMcp34(
      port,
      secret,
      async (client) => {
        const input = {
          opId: 'mask',
          batchId: 'test-batch',
          revision: 7,
          positive: [
            [-1, 0, 5],
            [-1, 7, 5],
          ],
          negative: [[1, 0, -5]],
          shared: [],
        };
        for (const extra of [
          { positive: [] },
          { shared: [[-1, 0, 5]] },
          {
            negative: [
              [1, 0, -5],
              [1, 0, -5],
            ],
          },
          { shared: [[0.5, 1, 2]] },
          { shared: Array.from({ length: 62 }, (_, i) => [i, 1, 3]) },
          { automatic: false },
          { positive: [[1, 2]] },
        ]) {
          const answer = await client.call('owf_run', {
            action: 'guide_mask',
            input: { ...input, ...extra },
          });
          assert.ok(answer.error);
        }
        assert.deepEqual(received, []);
        await client.call('owf_run', { action: 'guide_mask', input });
        assert.deepEqual(received, [{ name: 'guide_mask', args: input }]);
      },
      'guided',
    );
  });
});

test('numbered point prompts are bounded across roles in direct and guided profiles', async () => {
  const input = {
    batchId: snapshot.batchId,
    opId: 'point-1',
    revision: 7,
    positive: [1, 65536],
    negative: [2],
    shared: [3],
    candidateId: 'p2_0',
    targetId: 'p0_0',
    autoFill: 12,
  };
  const all = Array.from({ length: 64 }, (_, i) => i + 1);
  await fixture(async (port, received) => {
    for (const mode of ['classic', 'guided']) {
      await withMcp34(
        port,
        secret,
        async (c) => {
          const run = (action, params) =>
            mode === 'classic'
              ? c.call(action, params)
              : c.call('owf_run', { action, input: params });
          const before = received.length;
          for (const patch of [
            { batchId: undefined },
            { opId: undefined },
            { revision: undefined },
            { positive: undefined },
            { positive: [] },
            { positive: [0] },
            { positive: [1_000_001] },
            { negative: [1_000_001] },
            { shared: [1_000_001] },
            { positive: [-1] },
            { positive: [1.5] },
            { positive: [1, 1] },
            { positive: [[1, 2, 3]] },
            { shared: [2] },
            { negative: [1] },
            { shared: [65536] },
            { negative: [4, 4] },
            { negative: all },
            { shared: all },
            { positive: all, negative: [65], shared: [], autoFill: 64 },
            { autoFill: 3 },
            { autoFill: 0 },
            { autoFill: 65 },
            { autoFill: 4.5 },
            { autoFill: '5' },
            { slot: 9 },
            { targetId: '../other' },
            { candidateId: null },
            { automatic: false },
            { confirm: true },
          ]) {
            assert.ok((await run('point', { ...input, ...patch })).error, JSON.stringify(patch));
          }
          for (const [name, args] of [
            ['observe', { axis: 'Y' }],
            ['observe', { level: 2 }],
            ['observe', { candidateId: 'x' }],
            ['observe', { view: 'north' }],
            ['review', {}],
            ['review', { candidateId: 'm', axis: 'X', level: 0 }],
            ['review', { candidateId: 'm', opId: 'write' }],
            ['review', { candidateId: 'm', confirm: true }],
          ])
            assert.ok((await run(name, args)).error);
          assert.equal(received.length, before);
          for (const args of [
            input,
            { ...input, autoFill: 4 },
            { batchId: snapshot.batchId, opId: 'fresh', revision: 7, positive: [65536] },
            { ...input, positive: [65_537, 1_000_000], negative: [999_999], shared: [70001] },
            { ...input, negative: [1_000_000], shared: [65_537] },
            { ...input, shared: [1_000_000] },
            { ...input, positive: all, negative: [], shared: [], autoFill: 64 },
            { ...input, positive: [1], negative: all.slice(1), shared: [], autoFill: 64 },
          ]) {
            const result = await run('point', args);
            assert.deepEqual(result, { name: 'point', args });
            assert.deepEqual(received.at(-1), result);
          }
        },
        mode,
      );
    }
  });
});

test('observation and review preserve image and full response in either MCP profile', async () => {
  const labels = Array.from({ length: 64 }, (_, i) => ({ id: i + 1, role: 'anchor' }));
  await fixture(
    async (port, received) => {
      for (const mode of ['classic', 'guided']) {
        await raw(
          port,
          async ({ rpc }) => {
            for (const [action, input] of [
              ['observe', {}],
              ['observe', { axis: 'X', level: 0 }],
              ['observe', { targetId: 'p0_0', view: 'left', axis: 'Z', level: -100 }],
              ['review', { candidateId: 'p1_0', targetId: 'p0_0', view: 'front' }],
            ]) {
              const params =
                mode === 'classic'
                  ? { name: action, arguments: input }
                  : { name: 'owf_run', arguments: { action, input } };
              const { result } = await rpc('tools/call', { _meta, ...params });
              assert.deepEqual(received.at(-1), { name: action, args: input });
              assert.equal(result.isError, false);
              assert.deepEqual(result.structuredContent, { name: action, labels });
              assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
              assert.deepEqual(result.content[1], {
                type: 'image',
                data: 'YWJj',
                mimeType: 'image/png',
              });
            }
          },
          mode,
        );
      }
    },
    (socket, name) => socket.end(JSON.stringify({ name, labels, pngBase64: 'YWJj' }) + '\n'),
  );
});

test('planning discovery keeps the desktop transport but rejects other domains and malformed coordinates', async () => {
  await fixture(async (port, received) => {
    await withMcp34(
      port,
      secret,
      async (c) => {
        const names = await c.list();
        assert.ok(
          [
            'plan_context',
            'plan_inspect',
            'plan_style',
            'plan_mainline',
            'plan_landscape',
            'plan_apply',
            'plan_cancel',
            'plan_undo',
            'plan_preview',
            'plan_asset',
            'plan_lot',
            'plan_places',
            'plan_observe',
            'plan_locate',
            'plan_adjust',
            'plan_relation',
            'plan_choose',
          ].every((n) => names.includes(n)),
        );
        assert.ok(names.every((n) => n.startsWith('plan_')));
        assert.equal((await c.call('plan_context')).name, 'plan_context');
        const base = { batchId: 'trial', revision: 0 };
        const route = {
          ...base,
          streetId: 0,
          width: 3,
          points: [
            [-64, 1],
            [63, 1],
          ],
        };
        assert.deepEqual((await c.call('plan_mainline', route)).args, route);
        assert.equal(
          (await c.call('plan_lot', { ...base, lotId: 'l-1:0,1', action: 'skip' })).name,
          'plan_lot',
        );
        const harbor = { ...base, regionId: 1, style: 'waterfront', landmarks: true };
        const places = { ...base, kind: 'fishMarket', previewId: 'p-2', lotId: 'lot-0', limit: 1 };
        assert.deepEqual((await c.call('plan_style', harbor)).args, harbor);
        assert.deepEqual((await c.call('plan_places', places)).args, places);
        for (const [name, args] of [
          ['plan_style', { ...harbor, landmarks: 1 }],
          ['plan_style', { ...harbor, landmarks: 'false' }],
          ['plan_places', { ...places, kind: 'house' }],
          ['plan_places', { ...places, limit: 101 }],
          ['plan_places', { ...places, apply: true }],
          ['plan_observe', { ...base, view: 'section', sliceY: 0, token: 'no' }],
          [
            'plan_adjust',
            { ...base, frameId: 'f', opId: 'x', objectId: 'a', regionId: 1, approvals: [] },
          ],
          [
            'plan_relation',
            {
              ...base,
              frameId: 'f',
              opId: 'x',
              objectId: 'a',
              regionId: 1,
              required: true,
              relation: 'outdoor',
              confirmations: [],
            },
          ],
          ['plan_mainline', { ...route, width: 4 }],
          [
            'plan_mainline',
            {
              ...route,
              points: [
                [0, -65],
                [1, 0],
              ],
            },
          ],
          [
            'plan_mainline',
            {
              ...route,
              points: [
                [0, 1, 2],
                [1, 0],
              ],
            },
          ],
          ['plan_apply', { ...base, opId: 'not-previewed' }],
          ['plan_style', { ...base, regionId: 1, style: 'grid', path: 'private' }],
          ['plan_lot', { ...base, lotId: 'line\nbreak', action: 'skip' }],
          ['plan_asset', { ...base, assetId: 'valid', version: 0 }],
        ])
          assert.equal((await c.call(name, args)).error.code, 'INVALID_REQUEST');
        assert.equal(received.length, 5);
      },
      'planning',
    );
  });
});
