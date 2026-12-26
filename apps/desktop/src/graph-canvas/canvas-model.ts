import {
  surfaceNodes,
  type MaterialGraph,
  type EditableMaterialGraph,
  type MaterialPort,
  type SurfaceNode,
} from '@owf/client';
import {
  nodes,
  sockets,
  wire,
  connected,
  connect,
  anchor,
  inputFor,
  width,
  height,
  startPositions,
  type Point,
  type Positions,
  type Socket,
} from './graph-model';
import {
  activeIds,
  caption,
  channel,
  channelNames,
  inputName,
  inputs,
  linkIssue,
  outputs,
  replaceInput,
  type Channel,
  type Issue,
} from './editable';

export type Layout = { positions: Record<string, Point>; groups: string[][] };
type Pin = {
  node: string;
  target?: string;
  label: string;
  paired: boolean;
  at: Point;
  type: Channel;
};
type Link = { from: string; to: string; d: string; dim: boolean; type?: Channel };
type Card = {
  id: string;
  kind: keyof typeof surfaceNodes | 'altitude' | 'noise' | 'mix' | 'invert';
  title: string;
  muted: boolean;
};
type Result = { issue: Issue } | { graph: MaterialGraph };
function outputChannel(node: SurfaceNode): Channel {
  return node === 'height' ? 'height' : node === 'palette' ? 'material' : 'mask';
}
export function initialPositions(graph: MaterialGraph): Layout['positions'] {
  if (graph.version === 1) return startPositions;
  // Place each producer before all its consumers. Unused nodes remain editable below the route.
  const active = activeIds(graph);
  const positions: Layout['positions'] = Object.create(null);
  const { edges, nodes } = graph;
  const stepX = width + 54,
    stepY = height + 46;
  let top = 0;
  for (const live of [true, false]) {
    const subset = nodes.filter((n) => active.has(n.id) === live);
    const distances = new Map<string, number>();
    function depth(id: string, n: number) {
      if (active.has(id) !== live || n >= nodes.length || n <= (distances.get(id) ?? -1)) return;
      distances.set(id, n);
      for (const [src, to] of edges) if (to === id) depth(src, n + 1);
    }
    for (const n of subset) depth(n.id, 0);
    const max = Math.max(...distances.values(), 0);
    const column = new Map<number, number>();
    for (const n of subset) {
      const d = distances.get(n.id)!;
      let x = max - d;
      if (!live && !edges.some(([a, b]) => a === n.id || b === n.id)) {
        x = [0, 1, 2, 3].sort((a, b) => (column.get(a) ?? 0) - (column.get(b) ?? 0))[0]!;
      }
      const row = column.get(x) ?? 0;
      positions[n.id] = { x: x * stepX, y: (top + row) * stepY };
      column.set(x, row + 1);
    }
    top += Math.max(...column.values(), 0);
  }
  return positions;
}
export function retainedLayout(initial: Layout, raw: string | null): Layout {
  if (!raw) return initial;
  try {
    const data: Layout = JSON.parse(raw);
    const ids = Object.keys(initial.positions);
    const positions: Layout['positions'] = Object.create(null);
    const valid = (p: Point) =>
      p && [p.x, p.y].every((v) => Number.isFinite(v) && Math.abs(v) < 10000);
    for (const id of ids) if (valid(data.positions[id]!)) positions[id] = data.positions[id]!;
    for (const id of ids)
      if (!Object.hasOwn(positions, id)) {
        const p = { ...initial.positions[id]! };
        while (
          Object.values(positions).some(
            (q) => Math.abs(p.x - q.x) < width + 12 && Math.abs(p.y - q.y) < height + 12,
          )
        )
          p.y += height + 46;
        positions[id] = p;
      }
    const used = new Set<string>();
    const groups = data.groups
      .slice(0, 16)
      .map((g) => g.filter((id) => ids.includes(id) && !used.has(id)))
      .filter((g) => {
        if (
          g.length < 2 ||
          g.length > ids.length ||
          new Set(g).size !== g.length ||
          g.some((id) => used.has(id))
        )
          return false;
        for (const id of g) used.add(id);
        return true;
      });
    return { positions, groups };
  } catch {
    return initial;
  }
}
function curve(
  g: EditableMaterialGraph,
  positions: Layout['positions'],
  from: string,
  to: string,
  port: MaterialPort,
) {
  const a = positions[from],
    b = positions[to],
    node = g.nodes.find((n) => n.id === to);
  if (!a || !b || !node) return '';
  const x = a.x + width,
    y = a.y + height / 2,
    u = b.x,
    v = b.y + inputY(port);
  if (u > x) {
    const bend = Math.max(24, (u - x) * 0.45);
    return (
      'M' +
      x +
      ' ' +
      y +
      ' C' +
      (x + bend) +
      ' ' +
      y +
      ' ' +
      (u - bend) +
      ' ' +
      v +
      ' ' +
      u +
      ' ' +
      v
    );
  }
  const mid = Math.max(a.y, b.y) + height + 20;
  return (
    'M' +
    x +
    ' ' +
    y +
    ' C' +
    (x + 36) +
    ' ' +
    y +
    ' ' +
    (x + 30) +
    ' ' +
    mid +
    ' ' +
    (x + 8) +
    ' ' +
    mid +
    ' H' +
    (u - 8) +
    ' C' +
    (u - 30) +
    ' ' +
    mid +
    ' ' +
    (u - 36) +
    ' ' +
    v +
    ' ' +
    u +
    ' ' +
    v
  );
}
const inputY = (p: MaterialPort) =>
  p === 'a' ? height * 0.27 : p === 'b' ? height * 0.75 : height / 2;
export function scene(graph: MaterialGraph, positions: Layout['positions']) {
  const cards: Card[] = [],
    pins: Pin[] = [],
    links: Link[] = [];
  if (graph.version === 1) {
    for (const id of nodes) cards.push({ id, title: surfaceNodes[id], kind: id, muted: false });
    for (const s of sockets)
      pins.push({
        node: s.node,
        target: s.target,
        at: anchor(s.side),
        paired: !!connected(graph.edges, s),
        type: outputChannel(s.target ?? s.node),
        label: surfaceNodes[s.node] + (s.target ? ' 输入 · ' + surfaceNodes[s.target] : ' 输出'),
      });
    for (const edge of graph.edges)
      links.push({
        from: edge[0],
        to: edge[1],
        d: wire(edge, positions as Positions) ?? '',
        dim: graph.bypass && edge.includes('slope'),
        type: outputChannel(edge[0]),
      });
  } else {
    const active = activeIds(graph);
    for (const n of graph.nodes) {
      const title = caption(n, graph);
      cards.push({ id: n.id, kind: n.kind, title, muted: !active.has(n.id) });
      const output = outputs[n.kind];
      if (output)
        pins.push({
          node: n.id,
          at: { x: width, y: height / 2 },
          paired: graph.edges.some(([from]) => n.id === from),
          type: output,
          label: title + ' 输出 · ' + channelNames[output],
        });
      for (const port of inputs[n.kind])
        pins.push({
          node: n.id,
          target: port,
          at: { x: 0, y: inputY(port) },
          paired: graph.edges.some(([, to, p]) => to === n.id && p === port),
          type: channel(port),
          label: title + ' 输入 · ' + inputName(port),
        });
    }
    for (const [from, to, port] of graph.edges)
      links.push({
        from,
        to,
        d: curve(graph, positions, from, to, port),
        dim: !active.has(to),
        type: channel(port),
      });
  }
  return { cards, pins, links };
}
export type CanvasPin = Pin;
export function route(graph: MaterialGraph, pin: Pin, source?: string): Result {
  if (!pin.target || (!source && !pin.paired))
    return { issue: { node: pin.node, text: '请先点圆形输出，再点这里连接。' } };
  if (graph.version === 1) {
    const socket = sockets.find((s) => s.node === pin.node && s.target === pin.target) as Socket;
    if (source && inputFor(source as SurfaceNode, socket.node) !== socket)
      return {
        issue: {
          node: pin.node,
          text: '这里不能连接，请先点「' + surfaceNodes[socket.target!] + '」的圆形输出。',
        },
      };
    return {
      graph: { ...graph, edges: connect(graph.edges, socket, source as SurfaceNode | undefined) },
    };
  }
  const next = replaceInput(graph, pin.node, pin.target as MaterialPort, source);
  const issue = linkIssue(next);
  return issue ? { issue: { ...issue, node: pin.node } } : { graph: next };
}
