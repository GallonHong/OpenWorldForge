// Graph v1 is an editable description of the native surface pipeline. Only Rust samples it.
export const surfaceMaterials = {
  'minecraft:stone': ['石头', '#898989'],
  'minecraft:andesite': ['安山岩', '#a3a7aa'],
  'minecraft:cobblestone': ['圆石', '#6c6b68'],
  'minecraft:mossy_cobblestone': ['苔石', '#6b8155'],
  'minecraft:dirt': ['泥土', '#886147'],
  'minecraft:grass_block': ['草方块', '#6fa350'],
  'minecraft:sand': ['沙子', '#e1cf92'],
  'minecraft:snow_block': ['雪块', '#eef8ff'],
} as const;
export type SurfaceMaterial = keyof typeof surfaceMaterials;
export const surfaceNodes = {
  height: '地表高度',
  slope: '坡度筛选',
  range: '区域范围',
  mask: '范围蒙版',
  palette: '加权选块',
  output: '地表候选',
} as const;
export type SurfaceNode = keyof typeof surfaceNodes;
export type SurfaceEdge = [SurfaceNode, SurfaceNode];
export type MaterialGraph = {
  version: 1;
  enabled: boolean;
  seed: number;
  minSlope: number;
  bypass: boolean;
  edges: SurfaceEdge[];
  pool: { id: SurfaceMaterial; weight: number }[];
};
export function slopePreset(): MaterialGraph {
  return {
    version: 1,
    enabled: true,
    seed: 1898,
    minSlope: 45,
    bypass: false,
    edges: [
      ['height', 'slope'],
      ['slope', 'mask'],
      ['range', 'mask'],
      ['mask', 'palette'],
      ['palette', 'output'],
    ],
    pool: [
      { id: 'minecraft:stone', weight: 3 },
      { id: 'minecraft:andesite', weight: 1 },
    ],
  };
}

export function isSurfaceMaterial(id: unknown): id is SurfaceMaterial {
  return typeof id === 'string' && Object.hasOwn(surfaceMaterials, id);
}
export function isMaterialGraph(value: unknown): value is MaterialGraph {
  const g = value as MaterialGraph;
  const valid = (n: number, max: number) => Number.isInteger(n) && n >= 0 && n <= max;
  return (
    !!g &&
    Object.keys(g).length === 7 &&
    g.version === 1 &&
    typeof g.enabled === 'boolean' &&
    typeof g.bypass === 'boolean' &&
    valid(g.seed, 0xffffffff) &&
    valid(g.minSlope, 90) &&
    Array.isArray(g.pool) &&
    g.pool.length <= 8 &&
    g.pool.every(
      (item) =>
        !!item &&
        Object.keys(item).length === 2 &&
        isSurfaceMaterial(item.id) &&
        valid(item.weight, 1000),
    ) &&
    Array.isArray(g.edges) &&
    g.edges.length <= 16 &&
    g.edges.every(
      (pair) =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        pair.every((key) => typeof key === 'string' && Object.hasOwn(surfaceNodes, key)),
    )
  );
}
