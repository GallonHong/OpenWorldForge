import { describe, expect, it } from 'vitest';
import {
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
