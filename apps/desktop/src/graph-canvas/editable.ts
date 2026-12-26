import {
  editableGraph,
  slopePreset,
  surfaceNodes,
  type EditableMaterialGraph as Graph,
  type MaterialNode as Node,
  type MaterialLink,
  type MaterialPort,
} from '@owf/client';
export type Kind = Node['kind'];
export type Channel = 'height' | 'mask' | 'material';
export const channelNames = { height: '高度', mask: '范围', material: '方块' };
export const operations = { and: '只留重叠部分', or: '合并两个范围', subtract: '从 A 扣除 B' };
export const nodeNames = {
  height: surfaceNodes.height,
  range: surfaceNodes.range,
  slope: surfaceNodes.slope,
  palette: surfaceNodes.palette,
  output: surfaceNodes.output,
  mix: surfaceNodes.mask,
  noise: '随机斑块',
  altitude: '按高度筛选',
  invert: '反选范围',
};
export const help: Record<Kind | 'mask', [purpose: string, example: string]> = {
  height: ['读取每格地面的高度，不改变地形。', '接到「按高度筛选」，找出山顶。'],
  range: ['用地图上圈出的范围，保留边缘过渡和挖掉的空地。', '圈出河岸，扣掉中间的小路。'],
  slope: ['只选达到指定坡度的地面。', '设为 45°，只给陡坡铺石头。'],
  altitude: ['只选最低和最高海拔之间的地面。', '最低设为 76，最高设为 120，给这一段山坡铺雪。'],
  noise: [
    '把地面分成大小不一的斑块。稀疏度越高，留下的面积越小。',
    '大小设为 10 格、稀疏度设为 50，让草地上散布几片苔石。',
  ],
  invert: ['选中原先没选到的部分，仍避开区域外和孔洞。', '反选陡坡，让草只长在缓坡和平地上。'],
  mix: [
    '把两个范围合在一起，或用一个范围扣掉另一个。',
    'A 接高处，B 接陡坡。选「从 A 扣除 B」，只给平缓的山顶铺雪。',
  ],
  mask: ['只保留圈选区域内达到指定坡度的地面。', '圈出一座山，再筛出坡度至少 45° 的岩壁。'],
  palette: [
    '按份数随机铺方块。份数越大，出现得越多。',
    '石头 3 份，安山岩 1 份。铺得足够多时，大约四分之三是石头。',
  ],
  output: [
    '只使用连到这里的方块。返回地图查看分布，也可以打开三维预览。',
    '连接草方块和泥土的混合结果，查看草坡效果。',
  ],
};
export const inputs: Record<Kind, MaterialPort[]> = {
  height: [],
  slope: ['height'],
  altitude: ['height'],
  range: [],
  noise: [],
  invert: ['mask'],
  mix: ['a', 'b'],
  palette: ['mask'],
  output: ['material'],
};
export const outputs: Record<Kind, Channel | undefined> = {
  height: 'height',
  slope: 'mask',
  altitude: 'mask',
  range: 'mask',
  noise: 'mask',
  invert: 'mask',
  mix: 'mask',
  palette: 'material',
  output: undefined,
};
export const channel = (port: MaterialPort): Channel =>
  port === 'a' || port === 'b' ? 'mask' : port;
export const inputName = (port: MaterialPort) =>
  port === 'a' || port === 'b' ? '范围 ' + port.toUpperCase() : channelNames[port];
export function caption(node: Node, g: Graph) {
  const peers = g.nodes.filter((n) => n.kind === node.kind);
  return (
    nodeNames[node.kind] +
    (peers.length > 1 ? ' ' + (peers.findIndex((n) => n.id === node.id) + 1) : '')
  );
}
export type Issue = { node: string; text: string };

export function activeIds(g: Graph) {
  const ids = new Set<string>();
  function visit(id: string) {
    if (ids.has(id)) return;
    ids.add(id);
    for (const [from, to] of g.edges) if (to === id) visit(from);
  }
  for (const node of g.nodes) if (node.kind === 'output') visit(node.id);
  return ids;
}

// Quick editing feedback only. Native validation still owns the preview.
export function linkIssue(g: Graph): Issue | undefined {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const incoming = new Map<string, string>();
  const sources = new Map<string, string[]>();
  for (const [from, to, port] of g.edges) {
    const src = byId.get(from),
      dst = byId.get(to);
    if (!src || !dst)
      return { node: dst?.id ?? src?.id ?? g.nodes[0]!.id, text: '连线指向不存在的节点' };
    if (!inputs[dst.kind].includes(port) || outputs[src.kind] !== channel(port))
      return {
        node: to,
        text:
          '「' +
          caption(dst, g) +
          '」需要' +
          inputName(port) +
          '，不能连接「' +
          caption(src, g) +
          '」。',
      };
    const key = to + '.' + port;
    if (incoming.has(key))
      return { node: to, text: caption(dst, g) + ' 的' + inputName(port) + '输入有重复连线' };
    incoming.set(key, from);
    const list = sources.get(to) ?? [];
    list.push(from);
    sources.set(to, list);
  }
  const checked = new Set<string>(),
    stack = new Set<string>();
  function cycle(id: string): boolean {
    if (checked.has(id)) return false;
    if (stack.has(id)) return true;
    stack.add(id);
    if (sources.get(id)?.some(cycle)) return true;
    stack.delete(id);
    checked.add(id);
    return false;
  }
  for (const n of g.nodes)
    if (cycle(n.id)) return { node: n.id, text: '连线形成循环，请改接其他输出' };
}
export function editableIssue(g: Graph): Issue | undefined {
  const issue = linkIssue(g);
  if (issue) return issue;
  const active = activeIds(g);
  for (const n of g.nodes) {
    if (!active.has(n.id)) continue;
    const port = inputs[n.kind].find(
      (p) => !g.edges.some(([, to, input]) => to === n.id && p === input),
    );
    if (port)
      return {
        node: n.id,
        text: '「' + caption(n, g) + '」缺少输入，请接入' + inputName(port) + '。',
      };
  }
}
export function replaceInput(g: Graph, to: string, input: MaterialPort, from?: string) {
  const edges = g.edges.filter(([, dest, p]) => dest !== to || p !== input);
  if (from) edges.push([from, to, input]);
  return { ...g, edges };
}
export function createNode(g: Graph, kind: Exclude<Kind, 'output'>): Node {
  let i = 1;
  while (g.nodes.some((n) => n.id === kind + i)) i++;
  const id = kind + i;
  switch (kind) {
    case 'slope':
      return { id, kind, min: 30 };
    case 'altitude':
      return { id, kind, min: 70, max: 120 };
    case 'mix':
      return { id, kind, op: 'and' };
    case 'noise':
      return { id, kind, scale: 12, threshold: 50 };
    case 'palette':
      return { id, kind, pool: slopePreset().pool };
    default:
      return { id, kind };
  }
}
export function removeNode(g: Graph, id: string) {
  if (!g.nodes.some((n) => n.id === id && n.kind !== 'output')) return g;
  return {
    ...g,
    nodes: g.nodes.filter((n) => n.id !== id),
    edges: g.edges.filter(([from, to]) => from !== id && to !== id),
  };
}
export function branchPreset(type: 'noise' | 'altitude' | 'cover'): Graph {
  const g = editableGraph(slopePreset());
  const node: Node =
    type === 'altitude'
      ? { id: 'altitude', kind: 'altitude', min: 76, max: 2048 }
      : { id: 'noise', kind: 'noise', scale: 10, threshold: 52 };
  const edges: MaterialLink[] = type === 'altitude' ? [['height', 'altitude', 'height']] : [];
  return {
    ...g,
    nodes: [
      ...(type === 'altitude' ? [g.nodes[0]!] : []),
      node,
      { id: 'range', kind: 'range' },
      { id: 'mask', kind: 'mix', op: 'and' },
      {
        id: 'palette',
        kind: 'palette',
        pool:
          type === 'altitude'
            ? [{ id: 'minecraft:snow_block', weight: 1 }]
            : type === 'cover'
              ? [
                  { id: 'minecraft:grass_block', weight: 3 },
                  { id: 'minecraft:andesite', weight: 1 },
                ]
              : [
                  { id: 'minecraft:cobblestone', weight: 3 },
                  { id: 'minecraft:mossy_cobblestone', weight: 2 },
                ],
      },
      {
        id: 'output',
        kind: 'output',
        ...(type === 'cover' ? { vegetation: 35, decoration: 15 } : {}),
      },
    ],
    edges: [
      ...edges,
      [node.id, 'mask', 'a'],
      ['range', 'mask', 'b'],
      ['mask', 'palette', 'mask'],
      ['palette', 'output', 'material'],
    ],
  };
}
