import { describe, expect, it } from 'vitest';
import { editableGraph, slopePreset, isMaterialGraph } from '@owf/client';
import { graphIssue, graphMessage, readBrushes, presets } from './graph-model';
import {
  activeIds,
  branchPreset,
  createNode,
  linkIssue,
  removeNode,
  replaceInput,
} from './editable';
import { initialPositions, retainedLayout, route, scene } from './canvas-model';
describe('可编辑材质节点画布', () => {
  it('旧图与新增预设可混存，保留未接支路并拒绝断线结果', () => {
    expect(readBrushes(JSON.stringify(presets))).toEqual(presets);
    const g = branchPreset('noise');
    expect(isMaterialGraph(g)).toBe(true);
    const spare = createNode(g, 'invert');
    g.nodes.push(spare);
    expect(graphIssue(g)).toBeUndefined();
    expect(activeIds(g).has(spare.id)).toBe(false);
    const active = replaceInput(g, 'palette', 'mask', spare.id);
    expect(graphIssue(active)?.node).toBe(spare.id);
    expect(() => readBrushes(JSON.stringify([{ name: '残缺笔刷', graph: active }]))).toThrow();
    const ready = replaceInput(active, spare.id, 'mask', 'noise');
    expect(graphIssue(ready)).toBeUndefined();
    expect(activeIds(ready).has('mask')).toBe(false);
    expect(removeNode(ready, 'output')).toBe(ready);
    expect(graphIssue(removeNode(ready, 'noise'))?.node).toBe(spare.id);
  });
  it('端口按类型覆接，混合 A、B 分离，闲置支路仍拒绝自环和回路', () => {
    const g = editableGraph(slopePreset());
    const positions = initialPositions(g);
    const model = scene(g, positions);
    expect(model.links.every((l) => l.d.startsWith('M') && !l.d.includes('NaN'))).toBe(true);
    const input = model.pins.find((p) => p.node === 'mask' && p.target === 'a')!;
    expect(route(g, input, 'height')).toHaveProperty('issue');
    expect(route(g, input, 'mask')).toHaveProperty('issue');
    const direct = route(g, input, 'range');
    expect(direct).toHaveProperty('graph');
    if ('graph' in direct) expect(direct.graph.edges).toContainEqual(['range', 'mask', 'b']);
    const missing = route(g, input);
    if ('graph' in missing) expect(graphIssue(missing.graph)?.text).toContain('范围 A');
    const extra = createNode(g, 'invert');
    g.nodes.push(extra);
    const bypass = replaceInput(g, 'palette', 'mask', 'range');
    const cycle = replaceInput(
      replaceInput(bypass, extra.id, 'mask', 'mask'),
      'mask',
      'a',
      extra.id,
    );
    expect(linkIssue(cycle)?.text).toContain('循环');
    expect(linkIssue({ ...g, edges: [...g.edges, g.edges[0]!] })).toBeDefined();
    expect(linkIssue({ ...g, edges: [...g.edges, ['missing', 'mask', 'a']] })).toBeDefined();
  });
  it('独立布局按拓扑排布、移除过期分组并处理新增节点，不改变文档', () => {
    const g = branchPreset('altitude');
    const copy = structuredClone(g);
    const positions = initialPositions(g);
    for (const [a, b] of g.edges) expect(positions[a]!.x).toBeLessThan(positions[b]!.x);
    const next = { positions, groups: [] };
    const changed = retainedLayout(
      next,
      JSON.stringify({
        positions: { height: { x: 8, y: 44 }, lost: { x: 0, y: 0 } },
        groups: [
          ['lost', 'height'],
          ['mask', 'range'],
          ['mask', 'range'],
        ],
      }),
    );
    expect(changed.groups).toEqual([['mask', 'range']]);
    expect(changed.positions.height).toEqual({ x: 8, y: 44 });
    expect(Object.keys(changed.positions)).toHaveLength(g.nodes.length);
    expect(retainedLayout(next, '{')).toBe(next);
    expect(g).toEqual(copy);
  });
});
describe('画布可见名称与提示', () => {
  it('重复节点按显示顺序编号，保留真实连接编号', () => {
    const g = branchPreset('noise');
    g.nodes.push({ kind: 'noise', id: 'other_noise-22', scale: 8, threshold: 33 });
    const { cards, pins } = scene(g, initialPositions(g));
    expect(cards.filter((c) => c.kind === 'noise').map((c) => c.title)).toEqual([
      '随机斑块 1',
      '随机斑块 2',
    ]);
    expect(pins.find((p) => p.node === 'other_noise-22')?.label).toBe('随机斑块 2 输出 · 范围');
    expect(graphMessage('Error: 「noise 海岸」other_noise-22 · 材质图存在环路', g)).toBe(
      '「noise 海岸」「随机斑块 2」连线形成循环，请换一个来源。',
    );
  });
  it('旧图与可编辑图的缺线和方块数量提示使用界面名称', () => {
    expect(graphMessage('「山顶」palette 缺少来自 mask 的输入', slopePreset())).toContain(
      '「按比例混合方块」缺少输入，请连接「组合范围」',
    );
    expect(
      graphMessage('「北坡」mask · 缺少输入端口 b 的连线', branchPreset('altitude')),
    ).toContain('「组合范围」缺少输入，请接入范围 B');
    expect(graphMessage('「东坡」材质池为空或总权重为零，保留原地表')).toContain('份数');
    expect(graphMessage('Error: 请在桌面版运行地形生成')).toBe('请在桌面版运行地形生成');
  });
});
