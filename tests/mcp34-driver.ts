// A real stdio client for the isolated desktop test; credentials never
// appear on the process command line, in assertions or in MCP tool args.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

type Data = Record<string, any>;
type Client = {
  list(): Promise<string[]>;
  call(name: string, args?: Data): Promise<Data>;
  observeImage(name: string, args: Data): Promise<{ result: Data; image?: Buffer }>;
};

export async function withMcp34<T>(
  port: number,
  secret: string,
  run: (client: Client) => Promise<T>,
  mode: 'classic' | 'guided' | 'planning' = 'classic',
): Promise<T> {
  const child = spawn(process.execPath, [resolve('tools/mcp/extraction34.mjs')], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, OWF_MCP_PORT: String(port), OWF_MCP_TOKEN: secret, OWF_MCP_MODE: mode },
  });
  const exit = once(child, 'exit');
  const pending = new Map<number, { resolve: (data: Data) => void; reject: (e: Error) => void }>();
  let id = 0;
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    const message = JSON.parse(line);
    const task = pending.get(message.id);
    if (!task) return;
    if (message.error) task.reject(new Error('MCP error ' + message.error.code));
    else task.resolve(message.result);
  });
  lines.on('close', () => {
    for (const task of pending.values()) task.reject(new Error('MCP adapter disconnected'));
  });
  const send = (data: Data) =>
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
  async function rpc(method: string, params: Data = {}) {
    const current = ++id;
    const request = new Promise<Data>((resolve, reject) =>
      pending.set(current, { resolve, reject }),
    );
    const timeout = setTimeout(
      () => pending.get(current)?.reject(new Error('MCP timeout: ' + method)),
      70000,
    );
    try {
      send({ id: current, method, params });
      return await request;
    } finally {
      clearTimeout(timeout);
      pending.delete(current);
    }
  }
  try {
    await rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'owf-integration', version: '1' },
    });
    send({ method: 'notifications/initialized' });
    return await run({
      async list() {
        const list: Data[] = (await rpc('tools/list')).tools;
        for (const tool of list) {
          const { properties, required } = tool.inputSchema;
          if (
            properties?.opId &&
            !['batchId', 'revision', 'opId'].every((k) => required?.includes(k))
          )
            throw Error('Incomplete write contract: ' + tool.name);
        }
        return list.map((t) => t.name);
      },
      async call(name, args = {}) {
        return (await rpc('tools/call', { name, arguments: args })).structuredContent;
      },
      async observeImage(name, args) {
        const response = await rpc('tools/call', { name, arguments: args });
        const png = response.content.find(
          (item: Data) => item.type === 'image' && item.mimeType === 'image/png',
        );
        return {
          result: response.structuredContent,
          image: png && Buffer.from(png.data, 'base64'),
        };
      },
    });
  } finally {
    child.stdin.end();
    const timeout = setTimeout(() => child.kill(), 2000);
    try {
      await exit;
    } finally {
      clearTimeout(timeout);
    }
  }
}

type LocalCheck = {
  plugin: string;
  readonly: true;
  tools: string[];
  revision: number;
  total: number;
};
// Optional Windows check against an already opened, isolated test desktop.
// The installed plugin can only issue help and list requests in this mode.
export function verifyDeepseek34(port: number, secret: string): Promise<LocalCheck> {
  const local = process.env.LOCALAPPDATA;
  if (!local) throw Error('Missing local Harness installation');
  const exe = resolve(local, 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe');
  return new Promise((ok, fail) => {
    execFile(
      exe,
      [resolve('tools/mcp/deepseek34.cjs'), '--desktop-readonly'],
      {
        windowsHide: true,
        timeout: 25000,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          OWF_MCP_PORT: String(port),
          OWF_MCP_TOKEN: secret,
        },
      },
      (error, stdout) => {
        try {
          if (!error) {
            const data = JSON.parse(stdout.trim().split(/\r?\n/).at(-1)!);
            if (
              data.readonly === true &&
              typeof data.plugin === 'string' &&
              Number.isSafeInteger(data.total) &&
              Number.isSafeInteger(data.revision) &&
              Array.isArray(data.tools)
            )
              return ok(data);
          }
        } catch {
          /* Keep local endpoint diagnostics out of test reports. */
        }
        fail(new Error('DeepSeek Harness local read check failed'));
      },
    );
  });
}
