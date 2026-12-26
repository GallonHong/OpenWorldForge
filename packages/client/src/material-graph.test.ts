import { describe, expect, it } from 'vitest';
import {
  editableGraph,
  isMaterialGraph,
  isWorldPlan,
  parseWorldPlanPreview,
  riverValleyExample,
  slopePreset,
} from './world-plan';

describe('材质与道路扩展', () => {
  it('兼容原草稿，接受有界材质配置并拒绝未知版本和材料', () => {
    const doc = riverValleyExample();
    doc.regions[0]!.kind = 'road';
    doc.regions[1]!.kind = 'material';
    const graph = slopePreset();
    doc.regions[1]!.graph = graph;
    expect(isWorldPlan(doc)).toBe(true);
    expect(isMaterialGraph({ ...graph, pool: [] })).toBe(true);
    for (const bad of [
      { version: 2 },
      { minSlope: 91 },
      { seed: -1 },
      { edges: [['mask', 'unknown']] },
      { pool: [{ id: 'minecraft:bedrock', weight: 1 }] },
      { pool: [{ id: 'minecraft:sand', weight: 1001 }] },
      { layout: {} },
    ])
      expect(isMaterialGraph({ ...graph, ...bad })).toBe(false);
  });
  it('校验并行列长度、材质、树位及统计预算', () => {
    const n = 128 * 128;
    const sample = {
      columns: Array.from({ length: n }, () => [65, null, false, false, false]),
      roads: Array(n).fill(false),
      materials: Array(n).fill(null),
      diagnostics: [],
      stats: { recomputedPages: 16, reusedPages: 48, trees: 0, painted: 0 },
    };
    expect(parseWorldPlanPreview(sample)).toBe(sample);
    expect(() => parseWorldPlanPreview({ ...sample, materials: [] })).toThrow();
    expect(() =>
      parseWorldPlanPreview({ ...sample, stats: { ...sample.stats, reusedPages: 49 } }),
    ).toThrow();
    sample.materials[0] = 'unknown';
    expect(() => parseWorldPlanPreview(sample)).toThrow();
    sample.materials[0] = 'minecraft:dirt';
    sample.roads[0] = true;
    sample.columns[0]![2] = true;
    expect(() => parseWorldPlanPreview(sample)).toThrow();
  });
});
describe('材质图 v2 草稿', () => {
  it('升级复制权重与坡度，并把旁路表示为真实连线', () => {
    const fixed = slopePreset();
    fixed.bypass = true;
    fixed.minSlope = 73;
    const g = editableGraph(fixed);
    expect(g.nodes).toContainEqual({ id: 'slope', kind: 'slope', min: 73 });
    expect(g.edges).toContainEqual(['range', 'palette', 'mask']);
    fixed.pool[0]!.weight = 900;
    expect(g.nodes.find((n) => n.kind === 'palette')).toMatchObject({
      pool: [{ weight: 3 }, { weight: 1 }],
    });
    const doc = riverValleyExample();
    doc.regions[0]!.graph = g;
    expect(isWorldPlan(JSON.parse(JSON.stringify(doc)))).toBe(true);
  });
  it('受限参数、端口和 ID，拒绝多输出、非整数、过量和未知字段', () => {
    const g = editableGraph(slopePreset());
    expect(
      isMaterialGraph({
        ...g,
        nodes: [
          ...g.nodes,
          { id: 'n', kind: 'noise', scale: 1, threshold: 100 },
          { id: 'y', kind: 'altitude', min: -2048, max: 2048 },
        ],
      }),
    ).toBe(true);
    for (const node of [
      { kind: 'noise', scale: 0, threshold: 5 },
      { kind: 'noise', scale: 129, threshold: 5 },
      { kind: 'noise', scale: 22, threshold: 101 },
      { kind: 'mix', op: 'xor' },
      { kind: 'altitude', min: 8, max: 7 },
      { kind: 'altitude', min: 1, max: 2049 },
      { kind: 'altitude', min: -2049, max: 0 },
      { kind: 'slope', min: 1.5 },
      { kind: 'slope', min: -1 },
      { kind: 'output' },
      { kind: 'range', id: 'height' },
      { kind: 'palette', pool: [{ id: 'minecraft:grass', weight: 33 }] },
      { kind: 'height', id: '1bad' },
      { kind: 'invert', id: 'a'.repeat(33) },
      { kind: 'script' },
      { kind: 'range', x: 12 },
    ])
      expect(isMaterialGraph({ ...g, nodes: [...g.nodes, { id: 'n', ...node }] })).toBe(false);
    for (const invalid of [
      { nodes: g.nodes.slice(0, -1) },
      {
        nodes: Array.from({ length: 33 }, (_, i) => ({
          id: 'n' + i,
          kind: i === 0 ? 'output' : 'range',
        })),
      },
      { edges: Array(65).fill(g.edges[0]) },
      { edges: [['n', 'mask', 'unknown']] },
      { edges: [['n', 'mask']] },
      { layout: {} },
    ])
      expect(isMaterialGraph({ ...g, ...invalid })).toBe(false);
  });
});
describe('地表植物与装饰', () => {
  it('仅允许 v2 输出携带可选密度，保留旧图，拒绝空值和越界', () => {
    const g = editableGraph(slopePreset());
    const graph = (patch: object) => ({
      ...g,
      nodes: g.nodes.map((n) => (n.kind === 'output' ? { ...n, ...patch } : n)),
    });
    for (const valid of [
      {},
      { vegetation: 0 },
      { decoration: 100 },
      { vegetation: 100, decoration: 18 },
    ]) {
      const copy = JSON.parse(JSON.stringify(graph(valid)));
      expect(isMaterialGraph(copy)).toBe(true);
      expect(copy.nodes.at(-1)).toEqual({ kind: 'output', id: 'output', ...valid });
    }
    for (const bad of [
      { vegetation: 101 },
      { decoration: null },
      { vegetation: 0.5 },
      { decoration: -1 },
      { mode: 'tree' },
    ])
      expect(isMaterialGraph(graph(bad))).toBe(false);
    expect(isMaterialGraph({ ...slopePreset(), decoration: 10 })).toBe(false);
    expect(
      isMaterialGraph({
        ...g,
        nodes: g.nodes.map((n) => (n.kind === 'palette' ? { ...n, vegetation: 12 } : n)),
      }),
    ).toBe(false);
  });
  it('统计和逐列点缀对应，禁在道路、树位、预留区、水面和未着色列画标记', () => {
    const n = 128 * 128;
    const sample = {
      columns: Array.from({ length: n }, () => [64, null, false, false, false]),
      materials: Array(n).fill('minecraft:grass_block'),
      roads: Array(n).fill(false),
      diagnostics: [],
      stats: {
        recomputedPages: 4,
        reusedPages: 60,
        painted: n,
        trees: 0,
        plants: 1,
        decorations: 1,
      },
      details: Array(n).fill(null),
    };
    sample.details[0] = 'plant';
    sample.details[1] = 'decoration';
    expect(parseWorldPlanPreview(sample)).toBe(sample);
    expect(() => parseWorldPlanPreview({ ...sample, details: undefined })).toThrow();
    expect(() => parseWorldPlanPreview({ ...sample, details: ['plant', 'decoration'] })).toThrow();
    expect(() =>
      parseWorldPlanPreview({ ...sample, stats: { ...sample.stats, plants: 2 } }),
    ).toThrow();
    const empty = {
      ...sample,
      details: undefined,
      stats: { ...sample.stats, plants: 0, decorations: 0 },
    };
    expect(parseWorldPlanPreview(empty)).toBe(empty);
    for (const change of [
      { columns: [[64, 65, false, false, false], ...sample.columns.slice(1)] },
      { columns: [[64, null, true, false, false], ...sample.columns.slice(1)] },
      { columns: [[64, null, false, true, false], ...sample.columns.slice(1)] },
      { roads: [true, ...sample.roads.slice(1)] },
      { materials: [null, ...sample.materials.slice(1)] },
      { details: ['unknown', ...sample.details.slice(1)] },
    ])
      expect(() => parseWorldPlanPreview({ ...sample, ...change })).toThrow();
  });
});
