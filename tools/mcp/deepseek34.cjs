// Optional offline compatibility check. Run with the installed Harness
// executable as a Node runtime, not the regular account/profile entry point.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const { createServer } = require('node:net');
const { join, dirname } = require('node:path');
const { createInterface } = require('node:readline');

const readOnly = process.argv.includes('--desktop-readonly');

async function fixture() {
  const token = randomBytes(32).toString('hex');
  const rows = [
    { id: 'whole', kind: 'building', name: '合成商场', ready: true },
    ...Array.from('ABCDEF', (id) => ({
      id,
      kind: 'unit',
      name: '商铺' + id,
      parent: 'whole',
      ready: !['C', 'D'].includes(id),
    })),
  ];
  const snapshot = { revision: 7, batchId: 'sample', total: rows.length, candidates: rows };
  const calls = [];
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    const reader = createInterface({ input: socket });
    reader.once('line', (line) => {
      const request = JSON.parse(line);
      if (request.token !== token) return socket.destroy();
      calls.push(request.name);
      const result =
        request.name === 'list_candidates'
          ? snapshot
          : request.name === 'store_candidates' &&
              request.args.batchId === snapshot.batchId &&
              request.args.revision === 7
            ? { batchId: 'sample', simulated: true, accepted: request.args.candidateIds }
            : { error: { code: 'STALE', message: '请重新查询' } };
      socket.end(JSON.stringify(result) + '\n');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  return {
    token,
    port: server.address().port,
    calls,
    close() {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

function desktop() {
  const token = process.env.OWF_MCP_TOKEN;
  const port = Number(process.env.OWF_MCP_PORT);
  if (
    !token ||
    !/^[0-9a-fA-F]{64}$/.test(token) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw Error('Missing desktop grant');
  return { token, port, close() {} };
}

async function main() {
  if (!process.versions.electron || process.env.ELECTRON_RUN_AS_NODE !== '1')
    throw Error('Run this optional check under the installed DeepSeek Harness Node runtime.');
  const bundled = createRequire(
    join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'package.json'),
  );
  const plugin = bundled('@deepseek-ai/dsh-mcp-client');
  const { Context } = bundled('@deepseek-ai/cordis');
  const { version } = bundled('@deepseek-ai/dsh-mcp-client/package.json');
  const ctx = new Context();
  // Only the registry and optional test endpoint are stand-ins. The installed
  // plugin owns discovery, schema handling, stdio transport and execution.
  const tools = new Map();
  ctx.provide('tools', {
    register(tool) {
      tools.set(tool.name, tool);
      return () => tools.delete(tool.name);
    },
  });
  const endpoint = readOnly ? desktop() : await fixture();
  delete process.env.OWF_MCP_TOKEN;
  delete process.env.OWF_MCP_PORT;
  try {
    await plugin.apply(
      ctx,
      plugin.Config({
        serverName: 'owf',
        transport: 'stdio',
        command: 'node',
        cwd: __dirname,
        args: [join(__dirname, 'extraction34.mjs')],
        env: {
          OWF_MCP_MODE: 'guided',
          OWF_MCP_PORT: String(endpoint.port),
          OWF_MCP_TOKEN: endpoint.token,
        },
        reconnect: { enabled: false },
        failOnStartupError: true,
        startupTimeoutMs: 10000,
      }),
    );
    assert.deepEqual([...tools.keys()].sort(), ['mcp__owf__owf_help', 'mcp__owf__owf_run']);
    async function execute(name, input) {
      const tool = tools.get('mcp__owf__' + name);
      const result = await tool.execute(input, { signal: AbortSignal.timeout(8000) });
      return result.structuredContent;
    }
    if (readOnly) {
      // Never execute suggestions returned by the server on a live desktop.
      const help = await execute('owf_help', { query: 'list_candidates' });
      const list = await execute('owf_run', { action: 'list_candidates', input: { limit: 1 } });
      assert.ok(typeof list.batchId === 'string' && list.batchId.length > 0);
      assert.equal(list.batchId, help.batchId);
      assert.equal(list.revision, help.revision);
      assert.ok(Number.isSafeInteger(list.revision) && Number.isSafeInteger(list.total));
      assert.ok(
        Array.isArray(list.candidates) && list.candidates.length === Math.min(1, list.total),
      );
      console.log(
        JSON.stringify({
          plugin: version,
          readonly: true,
          tools: [...tools.keys()],
          total: list.total,
          revision: list.revision,
        }),
      );
      return;
    }
    const help = await execute('owf_help', { query: '商铺入库' });
    assert.equal(help.revision, 7);
    const action = help.actions.find((a) => a.arguments.action === 'store_candidates');
    assert.ok(action);
    assert.equal(action.arguments.input.batchId, help.batchId);
    assert.deepEqual(action.arguments.input.candidateIds, ['A', 'B', 'E', 'F']);
    const response = await execute('owf_run', action.arguments);
    assert.deepEqual(response.accepted, ['A', 'B', 'E', 'F']);
    assert.equal(response.simulated, true);
    await assert.rejects(
      execute('owf_run', {
        action: 'store_candidates',
        input: { ...action.arguments.input, opId: 'stale', revision: 6 },
      }),
      /STALE|重新查询/,
    );
    await assert.rejects(
      execute('owf_run', {
        action: 'store_candidates',
        input: { ...action.arguments.input, opId: 'old-batch', batchId: 'different' },
      }),
      /STALE|重新查询/,
    );
    const missing = { ...action.arguments.input };
    delete missing.batchId;
    await assert.rejects(
      execute('owf_run', { action: 'store_candidates', input: missing }),
      /batchId/,
    );
    await assert.rejects(execute('owf_run', { action: 'voxel_edit', input: {} }));
    assert.deepEqual(endpoint.calls, [
      'list_candidates',
      'store_candidates',
      'store_candidates',
      'store_candidates',
    ]);
    console.log(
      JSON.stringify({
        plugin: version,
        tools: [...tools.keys()],
        simulated: response.accepted,
        rejected: ['stale', 'old-batch', 'missing-batch', 'voxel_edit'],
      }),
    );
  } finally {
    await ctx.fiber.dispose();
    endpoint.close();
  }
  assert.equal(tools.size, 0);
}
main().catch((error) => {
  console.error(
    readOnly
      ? 'DeepSeek Harness local read check failed. Check the desktop grant and retry.'
      : error.message,
  );
  process.exitCode = 1;
});
