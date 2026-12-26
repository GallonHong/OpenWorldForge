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
  height: '地面高度',
  slope: '按坡度筛选',
  range: '圈选区域',
  mask: '组合范围',
  palette: '按比例混合方块',
  output: '生成结果',
} as const;
export type SurfaceNode = keyof typeof surfaceNodes;
export type SurfaceEdge = [SurfaceNode, SurfaceNode];
export type FixedMaterialGraph = {
  version: 1;
  enabled: boolean;
  seed: number;
  minSlope: number;
  bypass: boolean;
  edges: SurfaceEdge[];
  pool: { id: SurfaceMaterial; weight: number }[];
};
export function slopePreset(): FixedMaterialGraph {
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
  if ((value as { version?: unknown } | null)?.version === 2) return isEditable(value);
  const g = value as FixedMaterialGraph;
  const valid = (n: number, max: number) => Number.isInteger(n) && n >= 0 && n <= max;
  return (
    !!g &&
    Object.keys(g).length === 7 &&
    g.version === 1 &&
    typeof g.enabled === 'boolean' &&
    typeof g.bypass === 'boolean' &&
    valid(g.seed, 0xffffffff) &&
    valid(g.minSlope, 90) &&
    isPool(g.pool) &&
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
export type MaterialPool = FixedMaterialGraph['pool'];
export type MaterialNode =
  | { id: string; kind: 'height' | 'range' | 'invert' }
  | { id: string; kind: 'output'; vegetation?: number; decoration?: number }
  | { id: string; kind: 'slope'; min: number }
  | { id: string; kind: 'altitude'; min: number; max: number }
  | { id: string; kind: 'noise'; scale: number; threshold: number }
  | { id: string; kind: 'mix'; op: 'and' | 'or' | 'subtract' }
  | { id: string; kind: 'palette'; pool: MaterialPool };
export type MaterialPort = 'height' | 'mask' | 'a' | 'b' | 'material';
export type MaterialLink = [from: string, to: string, input: MaterialPort];
export type EditableMaterialGraph = {
  version: 2;
  enabled: boolean;
  seed: number;
  nodes: MaterialNode[];
  edges: MaterialLink[];
};
export type MaterialGraph = FixedMaterialGraph | EditableMaterialGraph;
const int = (v: number, min: number, max: number) => Number.isInteger(v) && v >= min && v <= max;
function isPool(pool: MaterialPool) {
  return (
    Array.isArray(pool) &&
    pool.length <= 8 &&
    pool.every(
      (item) =>
        !!item &&
        Object.keys(item).length === 2 &&
        isSurfaceMaterial(item.id) &&
        int(item.weight, 0, 1000),
    )
  );
}
const idOk = (id: string) => typeof id === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(id);
function validNode(n: MaterialNode) {
  if (!n || !idOk(n.id)) return false;
  const size = Object.keys(n).length;
  switch (n.kind) {
    case 'height':
    case 'range':
    case 'invert':
      return size === 2;
    case 'output':
      return Object.keys(n).every(
        (k) =>
          k === 'id' ||
          k === 'kind' ||
          ((k === 'vegetation' || k === 'decoration') && int(n[k]!, 0, 100)),
      );
    case 'slope':
      return size === 3 && int(n.min, 0, 90);
    case 'altitude':
      return size === 4 && int(n.min, -2048, 2048) && int(n.max, n.min, 2048);
    case 'noise':
      return size === 4 && int(n.scale, 1, 128) && int(n.threshold, 0, 100);
    case 'mix':
      return size === 3 && ['and', 'or', 'subtract'].includes(n.op);
    case 'palette':
      return size === 3 && isPool(n.pool);
    default:
      return false;
  }
}
// A disconnected edit may still be sent to Rust for diagnostics. No evaluation here.
function isEditable(value: unknown): value is EditableMaterialGraph {
  const g = value as EditableMaterialGraph;
  return (
    Object.keys(g).length === 5 &&
    typeof g.enabled === 'boolean' &&
    int(g.seed, 0, 0xffffffff) &&
    Array.isArray(g.nodes) &&
    g.nodes.length > 0 &&
    g.nodes.length <= 32 &&
    g.nodes.every(validNode) &&
    new Set(g.nodes.map((n) => n.id)).size === g.nodes.length &&
    g.nodes.filter((n) => n.kind === 'output').length === 1 &&
    Array.isArray(g.edges) &&
    g.edges.length <= 64 &&
    g.edges.every(
      (e) =>
        Array.isArray(e) &&
        e.length === 3 &&
        idOk(e[0]) &&
        idOk(e[1]) &&
        ['height', 'mask', 'a', 'b', 'material'].includes(e[2]),
    )
  );
}

export function editableGraph(g: FixedMaterialGraph): EditableMaterialGraph {
  return {
    version: 2,
    enabled: g.enabled,
    seed: g.seed,
    nodes: [
      { id: 'height', kind: 'height' },
      { id: 'slope', kind: 'slope', min: g.minSlope },
      { id: 'range', kind: 'range' },
      { id: 'mask', kind: 'mix', op: 'and' },
      { id: 'palette', kind: 'palette', pool: structuredClone(g.pool) },
      { id: 'output', kind: 'output' },
    ],
    edges: g.edges.map(([from, to]): MaterialLink => [
      to === 'palette' && g.bypass ? 'range' : from,
      to,
      to === 'slope'
        ? 'height'
        : to === 'mask'
          ? from === 'slope'
            ? 'a'
            : 'b'
          : to === 'palette'
            ? 'mask'
            : 'material',
    ]),
  };
}
