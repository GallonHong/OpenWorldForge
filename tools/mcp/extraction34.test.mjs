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
      assert.equal(names.length, 16);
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
        assert.equal((await rpc('tools/list', { _meta })).result.tools.length, 16);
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
