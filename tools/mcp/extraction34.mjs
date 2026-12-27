#!/usr/bin/env node
// The desktop owns the grant and all operations. Only the enumerated
// tools for the selected grant cross this private connection, never raw MCP messages.
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { guidedCall, guidedTools } from './guide34.mjs';

const port = Number(process.env.OWF_MCP_PORT);
const token = process.env.OWF_MCP_TOKEN ?? '';
delete process.env.OWF_MCP_TOKEN;
const requestLimit = 256 * 1024;
const resultLimit = 1024 * 1024;
const version = '2026-07-28';
const legacy = '2025-11-25';
const planning = process.env.OWF_MCP_MODE === 'planning';
const serverInfo = {
  name: planning ? 'OpenWorldForge Planning' : 'OpenWorldForge Extraction',
  version: '1.0.0',
};
const capabilities = { tools: { listChanged: false } };
const instructions = planning
  ? '先调 plan_context 看全貌，plan_observe 取景，plan_locate 反查像素。按当前帧和真实编号使用 plan_relation、plan_adjust 或 plan_choose，重新生成后旧图失效。纯文本传 textOnly:true。使用 plan_inspect 检查影响。渔港或山城需要生活设施时明确传 landmarks:true，再用 plan_places 查实际位置。重试使用相同 opId。仅明确授权时应用到独立草稿，不会保存或写入真实地图。'
  : process.env.OWF_MCP_MODE === 'classic'
    ? '目标限定为桌面选区。按编号分割时先 observe，再 point，最后 review。写入前读取修订和对象编号，按 opId 重试，跳过待核项。'
    : '先用 owf_help(query=用户目标)。从 actions 选一个动作，把 arguments 原样传给 owf_run。按编号分割时依次查询 observe、point、review。若 needs 非空先补齐。不要猜编号、坐标或修订。超时先查进度，重试沿用相同 opId。操作完成后只报告成功数、待核数和原因。';
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const idSchema = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9._:-]+$' };
const array = (items, minItems, maxItems) => ({ type: 'array', items, minItems, maxItems });
const coord = integer(-2147483648, 2147483647);
const point = array(coord, 3, 3);
// Anchor ids are one-based source slots, including gaps in sparse selections.
const anchorNumber = integer(1, 1_000_000);
const types = {
  id: idSchema,
  offset: integer(0, Number.MAX_SAFE_INTEGER),
  revision: integer(0, Number.MAX_SAFE_INTEGER),
  limit: integer(1, 100),
  pixel: integer(0, 2047),
  coordinate: coord,
  view: { type: 'string', enum: ['front', 'right', 'back', 'left', 'top', 'bottom'] },
  axis: { type: 'string', enum: ['X', 'Y', 'Z'] },
  ids: { ...array(idSchema, 1, 256), uniqueItems: true },
  group: { ...array(idSchema, 2, 256), uniqueItems: true },
  points: array(point, 1, 4096),
  seeds: array(point, 1, 32),
  anchors: array(point, 1, 64),
  extraAnchors: array(point, 0, 63),
  pins: { ...array(anchorNumber, 1, 64), uniqueItems: true },
  extraPins: { ...array(anchorNumber, 0, 63), uniqueItems: true },
  pinBudget: integer(1, 64),
  planLotId: { type: 'string', minLength: 1, maxLength: 64, pattern: '^[!-~]+$' },
  planToggle: { type: 'boolean' },
  planPlaceKind: { type: 'string', enum: ['pier', 'fishMarket', 'tavern', 'lookout'] },
  planLotAction: { type: 'string', enum: ['skip', 'retry'] },
  planVersion: integer(1, Number.MAX_SAFE_INTEGER),
  planId: integer(0, 0xffff_ffff),
  planStyle: { type: 'string', enum: ['grid', 'waterfront', 'hillside', 'oldtown'] },
  planPaving: { type: 'string', enum: ['stone', 'brick', 'gravel', 'town'] },
  planSpacing: integer(12, 64),
  planLot: integer(5, 48),
  planWidth: { ...integer(1, 13), enum: [1, 3, 5, 7, 9, 11, 13] },
  planLine: array(array(integer(-64, 63), 2, 2), 2, 32),
  planHeight: integer(1, 80),
  planDensity: integer(0, 100),
  planLevel: integer(40, 120),
  planDepth: integer(1, 32),
};
const catalog = JSON.parse(
  readFileSync(
    new URL(planning ? './plan-tools.json' : './extraction34-tools.json', import.meta.url),
    'utf8',
  ),
);
const tools = Object.entries(catalog).map(([name, { description, args }]) => {
  const properties = {},
    required = [];
  for (const [key, type] of Object.entries(args)) {
    if (!type.endsWith('?')) required.push(key);
    properties[key] = types[type.replace(/\?$/, '')];
  }
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
  };
});
const published = planning ? tools : guidedTools(tools);
function valid(schema, value) {
  if (schema.type === 'boolean') return typeof value === 'boolean';
  if (schema.type === 'integer')
    return (
      Number.isSafeInteger(value) &&
      value >= schema.minimum &&
      value <= schema.maximum &&
      (!schema.enum || schema.enum.includes(value))
    );
  if (schema.type === 'array')
    return (
      Array.isArray(value) &&
      value.length >= schema.minItems &&
      value.length <= schema.maxItems &&
      (!schema.uniqueItems || new Set(value).size === value.length) &&
      value.every((v) => valid(schema.items, v))
    );
  return (
    typeof value === 'string' &&
    (schema.enum
      ? schema.enum.includes(value)
      : value.length <= schema.maxLength && new RegExp(schema.pattern).test(value))
  );
}
const failure = (code, message) => ({ error: { code, message } });
function callDesktop(name, args, signal) {
  const schema = tools.find((t) => t.name === name)?.inputSchema;
  if (
    !schema ||
    !object(args) ||
    schema.required.some((key) => !Object.hasOwn(args, key)) ||
    Object.entries(args).some(
      ([k, v]) => !Object.hasOwn(schema.properties, k) || !valid(schema.properties[k], v),
    ) ||
    Object.hasOwn(args, 'axis') !== Object.hasOwn(args, 'level') ||
    (name === 'select_by_seeds' && args.seeds.length > 1 && !args.candidateId)
  )
    return failure(
      'INVALID_REQUEST',
      name === 'point'
        ? '使用 observe 返回的整数编号 1 至 1000000，至少一个正点。不要填 XYZ。请核对批次、操作号和修订。'
        : planning
          ? '请核对规划参数、对象编号、批次和修订，先查询 plan_context。'
          : '请核对参数、当前修订和候选编号。可用 owf_help 查询。',
    );
  if (name === 'point') {
    const pins = [...args.positive, ...(args.negative ?? []), ...(args.shared ?? [])];
    if (new Set(pins).size !== pins.length || pins.length > (args.autoFill ?? 64))
      return failure(
        'INVALID_REQUEST',
        '三组编号不能重复，合计最多 64 个。autoFill 必须不小于本次提交的总点数。',
      );
  }
  if (name === 'guide_mask') {
    const all = [...args.positive, ...(args.negative ?? []), ...(args.shared ?? [])];
    if (all.length > 64 || new Set(all.map((p) => p.join(','))).size !== all.length)
      return failure(
        'INVALID_REQUEST',
        '蒙版最多 64 个不同的世界坐标。正点、负点和共享点不能重叠。',
      );
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-fA-F0-9]{64}$/.test(token))
    return failure(
      'NOT_CONFIGURED',
      planning
        ? '请在世界规划中授权 MCP 并配置本机端口和临时密钥。'
        : '请在提取窗口启用 MCP，并配置本机端口与授权凭据。',
    );
  const body = JSON.stringify({ token, name, args }) + '\n';
  if (Buffer.byteLength(body) > requestLimit) return failure('LIMIT', '请求过大，请缩小操作范围。');
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(failure('CANCELLED', '已取消'));
    const socket = connect({ host: '127.0.0.1', port });
    const chunks = [];
    let size = 0;
    const finish = (data) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      socket.destroy();
      resolve(data);
    };
    const abort = () => finish(failure('CANCELLED', '已取消'));
    const timer = setTimeout(
      () => finish(failure('TIMEOUT', '连接超时，重新连接后请先查批次。')),
      65000,
    );
    signal.addEventListener('abort', abort, { once: true });
    socket.once('connect', () => socket.write(body));
    socket.once('error', () => finish(failure('UNAVAILABLE', '本机授权不可用，请核对桌面连接。')));
    socket.once('end', () => finish(failure('DISCONNECTED', '连接已断开，请先查批次。')));
    socket.on('data', (chunk) => {
      size += chunk.length;
      if (size > resultLimit + 1) return finish(failure('LIMIT', '响应过大，请分页查询。'));
      chunks.push(chunk);
      if (!chunk.includes(10)) return;
      try {
        const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (object(result)) return finish(result);
      } catch {
        /* Never expose payloads or credentials in diagnostics. */
      }
      finish(failure('INVALID_RESULT', '桌面返回数据无效。'));
    });
  });
}

const inflight = new Map();
let phase = 'new';
function send(id, body) {
  const line = JSON.stringify({ jsonrpc: '2.0', id, ...body });
  process.stdout.write(line + '\n');
}
function rpcError(id, code, message, data) {
  send(id, { error: { code, message, data } });
}
async function dispatch(msg) {
  if (!object(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string')
    return rpcError(null, -32600, 'Invalid request');
  const { id, method, params = {} } = msg;
  if (id === undefined) {
    if (method === 'notifications/initialized' && phase === 'starting') phase = 'ready';
    if (method === 'notifications/cancelled') inflight.get(params?.requestId)?.abort();
    return;
  }
  if (typeof id !== 'string' && !Number.isSafeInteger(id))
    return rpcError(null, -32600, 'Invalid request ID');
  if (!object(params) || inflight.has(id))
    return rpcError(id, -32602, 'Invalid parameters or duplicate ID');
  const meta = params._meta;
  const wanted = meta?.['io.modelcontextprotocol/protocolVersion'];
  const modern = wanted !== undefined || method === 'server/discover';
  const reply = (result) =>
    send(id, {
      result: modern
        ? {
            ...result,
            resultType: 'complete',
            _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
          }
        : result,
    });
  if (modern) {
    if (typeof wanted !== 'string' || !object(meta['io.modelcontextprotocol/clientCapabilities']))
      return rpcError(id, -32602, 'Missing MCP metadata');
    if (wanted !== version)
      return rpcError(id, -32022, 'Unsupported protocol version', { supported: [version] });
    if (method === 'server/discover')
      return reply({
        supportedVersions: [version],
        capabilities,
        instructions,
        ttlMs: 0,
        cacheScope: 'private',
      });
  } else if (method === 'initialize') {
    if (
      phase !== 'new' ||
      typeof params.protocolVersion !== 'string' ||
      !object(params.capabilities) ||
      !object(params.clientInfo)
    )
      return rpcError(id, -32602, 'Invalid initialize');
    phase = 'starting';
    return reply({ protocolVersion: legacy, capabilities, serverInfo, instructions });
  }
  if (method === 'ping') return reply({});
  if (!modern && phase !== 'ready')
    return rpcError(id, -32002, 'Initialize first or supply per-request MCP metadata');
  if (method === 'tools/list')
    return reply({ tools: published, ...(modern ? { ttlMs: 0, cacheScope: 'private' } : {}) });
  if (method !== 'tools/call') return rpcError(id, -32601, 'Method not found');
  const { name, arguments: args = {} } = params;
  if (!published.some((t) => t.name === name) || !object(args))
    return rpcError(id, -32602, 'Unknown tool or invalid arguments');
  const controller = new AbortController();
  const call = async (tool, input) => callDesktop(tool, input, controller.signal);
  if (inflight.size >= 8) return rpcError(id, -32000, 'Too many simultaneous requests');
  inflight.set(id, controller);
  try {
    const data = await (name === 'owf_help' || name === 'owf_run'
      ? guidedCall(name, args, tools, call)
      : call(name, args));
    if (controller.signal.aborted) return;
    const { pngBase64, ...structuredContent } = data;
    const content = [{ type: 'text', text: JSON.stringify(structuredContent) }];
    if (typeof pngBase64 === 'string')
      content.push({ type: 'image', data: pngBase64, mimeType: 'image/png' });
    reply({ isError: !!data.error, content, structuredContent });
  } catch {
    if (!controller.signal.aborted) rpcError(id, -32603, 'Tool execution failed');
  } finally {
    inflight.delete(id);
  }
}

// Discard oversized lines without accumulating arbitrary input in readline.
let bytes = 0,
  parts = [];
for await (const chunk of process.stdin) {
  let start = 0;
  while (start < chunk.length) {
    const end = chunk.indexOf(10, start);
    const slice = chunk.subarray(start, end === -1 ? chunk.length : end);
    bytes += slice.length;
    if (bytes < requestLimit) parts.push(slice);
    if (end === -1) break;
    if (bytes >= requestLimit) rpcError(null, -32600, 'Input exceeds 256 KiB');
    else {
      try {
        const msg = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)),
        );
        void dispatch(msg).catch(() => rpcError(null, -32603, 'Internal error'));
      } catch {
        rpcError(null, -32700, 'Parse error');
      }
    }
    bytes = 0;
    parts = [];
    start = end + 1;
    if (process.stdout.writableNeedDrain) await once(process.stdout, 'drain');
  }
}
for (const controller of inflight.values()) controller.abort();
