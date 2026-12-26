import {
  isMaterialGraph,
  slopePreset,
  surfaceNodes,
  type MaterialGraph,
  type MaterialPort,
  type SurfaceNode,
  type SurfaceEdge,
} from '@owf/client';

import { branchPreset, caption, editableIssue, inputName } from './editable';
export const nodes = Object.keys(surfaceNodes) as SurfaceNode[];
export type Point = { x: number; y: number };
export type Positions = Record<SurfaceNode, Point>;
export const startPositions: Positions = {
  height: { x: 0, y: 0 },
  slope: { x: 212, y: 0 },
  output: { x: 424, y: 0 },
  range: { x: 0, y: 156 },
  mask: { x: 212, y: 156 },
  palette: { x: 424, y: 156 },
};
export const width = 170,
  height = 88;
export type Socket = {
  node: SurfaceNode;
  target?: SurfaceNode;
  side: 'left' | 'right' | 'top' | 'bottom';
};
// target denotes the input's canonical data source; palette also accepts the raw range.
export const sockets: Socket[] = [
  { node: 'height', side: 'right' },
  { node: 'slope', target: 'height', side: 'left' },
  { node: 'slope', side: 'bottom' },
  { node: 'range', side: 'right' },
  { node: 'mask', target: 'range', side: 'left' },
  { node: 'mask', target: 'slope', side: 'top' },
  { node: 'mask', side: 'right' },
  { node: 'palette', target: 'mask', side: 'left' },
  { node: 'palette', side: 'top' },
  { node: 'output', target: 'palette', side: 'bottom' },
];
export function inputFor(source: SurfaceNode, dest: SurfaceNode) {
  return sockets.find(
    (p) =>
      p.node === dest &&
      !!p.target &&
      (p.target === source || (dest === 'palette' && source === 'range')),
  );
}
export function anchor(side: Socket['side']) {
  return {
    x: side === 'left' ? 0 : side === 'right' ? width : width / 2,
    y: side === 'top' ? 0 : side === 'bottom' ? height : height / 2,
  };
}
export function wire([from, to]: SurfaceEdge, positions: Positions) {
  const src = sockets.find((p) => p.node === from && !p.target),
    dest = inputFor(from, to);
  if (!src || !dest) return;
  const a = anchor(src.side),
    b = anchor(dest.side);
  const x = positions[from].x + a.x,
    y = positions[from].y + a.y,
    u = positions[to].x + b.x,
    v = positions[to].y + b.y;
  if (from === 'range' && to === 'palette') {
    const bottom = Math.max(y, v, positions.mask.y + height) + 26;
    return `M${x} ${y} C${x + 40} ${y} ${x + 10} ${bottom} ${x + 50} ${bottom} H${u - 50} C${u - 10} ${bottom} ${u - 40} ${v} ${u} ${v}`;
  }
  if (src.side === 'right') return `M${x} ${y} C${x + 36} ${y} ${u - 36} ${v} ${u} ${v}`;
  const bend = src.side === 'top' ? -36 : 36;
  return `M${x} ${y} C${x} ${y + bend} ${u} ${v - bend} ${u} ${v}`;
}

export function connected(edges: SurfaceEdge[], socket: Socket) {
  return edges.find(([src, dest]) =>
    socket.target ? inputFor(src, dest) === socket : src === socket.node,
  );
}
export function connect(edges: SurfaceEdge[], socket: Socket, from?: SurfaceNode): SurfaceEdge[] {
  const kept = edges.filter(([src, dest]) => inputFor(src, dest) !== socket);
  return from ? [...kept, [from, socket.node]] : kept;
}
export function issueFor(edges: SurfaceEdge[]) {
  const bad = edges.find(([a, b]) => !inputFor(a, b));
  if (bad)
    return { node: bad[1], text: `${surfaceNodes[bad[0]]} 无法接入 ${surfaceNodes[bad[1]]}` };
  const missing = sockets.find((p) => p.target && !connected(edges, p));
  if (missing)
    return {
      node: missing.node,
      text: `「${surfaceNodes[missing.node]}」缺少输入，请连接「${surfaceNodes[missing.target!]}」。`,
    };
  if (edges.length > 5)
    return { node: 'palette' as const, text: '输入有重复连线，请检查或恢复默认连线' };
}
export function bounds(pos: Record<string, Point>, ids: string[]) {
  const x = Math.min(...ids.map((id) => pos[id]!.x)),
    y = Math.min(...ids.map((id) => pos[id]!.y));
  return {
    x,
    y,
    w: Math.max(...ids.map((id) => pos[id]!.x)) + width - x,
    h: Math.max(...ids.map((id) => pos[id]!.y)) + height - y,
  };
}
export type View = Point & { zoom: number };
export function fit(pos: Record<string, Point>, w: number, h: number): View {
  const r = bounds(pos, Object.keys(pos));
  const zoom = Math.min(1.25, (w - 40) / r.w, (h - 64) / r.h);
  return { x: (w - r.w * zoom) / 2 - r.x * zoom, y: (h - r.h * zoom) / 2 - r.y * zoom - 6, zoom };
}
export function zoomAround(v: View, focus: Point, amount: number): View {
  const zoom = Math.max(0.08, Math.min(2, v.zoom * amount));
  return {
    zoom,
    x: focus.x - ((focus.x - v.x) * zoom) / v.zoom,
    y: focus.y - ((focus.y - v.y) * zoom) / v.zoom,
  };
}
export type Brush = { name: string; graph: MaterialGraph };
export const presets: Brush[] = [
  { name: '岩坡 · 石头与安山岩', graph: slopePreset() },
  {
    name: '林地 · 草方块与苔石',
    graph: {
      ...slopePreset(),
      bypass: true,
      pool: [
        { id: 'minecraft:grass_block', weight: 5 },
        { id: 'minecraft:mossy_cobblestone', weight: 1 },
      ],
    },
  },
  {
    name: '沙地 · 全区域',
    graph: { ...slopePreset(), bypass: true, pool: [{ id: 'minecraft:sand', weight: 1 }] },
  },
];

presets.push(
  { name: '山顶积雪 · 海拔 76 格以上', graph: branchPreset('altitude') },
  { name: '斑驳石路 · 随机斑块', graph: branchPreset('noise') },
  { name: '草地 · 蕨与苔藓地毯', graph: branchPreset('cover') },
);
export const graphIssue = (g: MaterialGraph) =>
  g.version === 1 ? issueFor(g.edges) : editableIssue(g);
export const brushKey = 'owf.world-planning.material-brushes.v1';
export function readBrushes(raw: string | null): Brush[] {
  if (!raw) return [];
  const list: unknown = JSON.parse(raw);
  if (
    !Array.isArray(list) ||
    list.length > 32 ||
    !list.every(
      (b) =>
        b &&
        typeof b.name === 'string' &&
        b.name.trim() &&
        b.name.length <= 48 &&
        isMaterialGraph(b.graph) &&
        !graphIssue(b.graph),
    )
  )
    throw new Error('本机笔刷数据无效');
  return list as Brush[];
}
/** Preserve region names verbatim. Map only graph diagnostics, never document IDs. */
export function graphMessage(raw: string, graph?: MaterialGraph) {
  const message = raw.replace(/^Error:\s*/, '');
  const [, prefix = '', why = message] = message.match(/^(「.*」)([^「」]*)$/) ?? [];
  const name = (id: string) => {
    if (graph?.version === 2) {
      const n = graph.nodes.find((n) => n.id === id);
      if (n) return caption(n, graph);
    }
    return Object.hasOwn(surfaceNodes, id) ? surfaceNodes[id as SurfaceNode] : '该节点';
  };
  const missing = why.match(/^([\w-]+) 缺少来自 ([\w-]+) 的输入$/);
  if (missing)
    return prefix + '「' + name(missing[1]!) + '」缺少输入，请连接「' + name(missing[2]!) + '」。';
  const linked = why.match(/^([\w-]+) → ([\w-]+) (端口不匹配|重复连线)$/);
  if (linked)
    return (
      prefix +
      '「' +
      name(linked[1]!) +
      '」和「' +
      name(linked[2]!) +
      '」' +
      (linked[3] === '重复连线' ? '已经连接。' : '无法连接，请检查两端的类型。')
    );
  const error = why.match(/^([\w-]+) · (.*)$/);
  const detail = (error?.[2] ?? why)
    .replace(
      '材质池为空或总权重为零，保留原地表',
      '没有可用的方块，保留原地面。请添加方块并把份数设为 1 以上。',
    )
    .replace('材质图存在环路', '连线形成循环，请换一个来源。')
    .replace(
      '斑块尺度须为 1 至 128，阈值须为 0 至 100',
      '斑块大小应为 1 至 128 格，稀疏度应为 0 至 100',
    )
    .replace(
      /缺少输入端口 (height|mask|material|a|b) 的连线/,
      (_, port: MaterialPort) => '缺少输入，请接入' + inputName(port) + '。',
    )
    .replace(
      /输入端口 (height|mask|material|a|b) 与 ([\w-]+) 的类型不匹配/,
      (_, port: MaterialPort, id: string) =>
        '需要' + inputName(port) + '，不能连接「' + name(id) + '」。',
    )
    .replace(
      /输入端口 (height|mask|material|a|b) 重复接线/,
      (_, port: MaterialPort) => inputName(port) + '已连接，请先断开原来的线。',
    )
    .replace(/不支持材质 \S+ 或权重超出 0 至 1000/, '请使用列表内的方块，份数应在 0 到 1000 之间。')
    .replace('方块池最多 8 项', '最多混合 8 种方块');
  return prefix + (error ? '「' + name(error[1]!) + '」' : '') + detail;
}
