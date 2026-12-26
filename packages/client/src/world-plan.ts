import { invoke, isTauri } from '@tauri-apps/api/core';
import { parsePreview } from './voxels';
import { createSchematic, encodeSchematic } from './archivox';
import type { SceneBlock } from './archivox/scene';
import shape from '../../../contracts/world-plan.example.json';

import {
  isMaterialGraph,
  isSurfaceMaterial,
  type MaterialGraph,
  type SurfaceMaterial,
} from './material-graph';
export * from './material-graph';
import { isPlanNature, isNaturePreview, type PlanNature, type NaturePreview } from './plan-nature';
import { isCityPlan, isCityPreview, type CityPlan, type CityPreview } from './city-plan';
export * from './plan-nature';
export * from './city-plan';
export { readCityAsset } from './city-asset';

// Region vertices are integral grid edges. +X is east, +Z south.
export type GridPoint = [number, number];
export type PlanKind = 'mountain' | 'lake' | 'forest' | 'reserve' | 'road' | 'material';
export interface PlanRegion {
  id: number;
  name: string;
  enabled: boolean;
  kind: PlanKind;
  outer: GridPoint[];
  holes: GridPoint[][];
  boundary: 'exact' | 'bounded' | 'natural';
  deviation: number;
  feather: number;
  seed: number;
  height: number;
  level: number;
  depth: number;
  density: number;
  graph?: MaterialGraph;
}
export interface PlanDocument {
  version: 1;
  seed: number;
  regions: PlanRegion[];
  nature?: PlanNature;
  city?: CityPlan;
}
// Row-major 128x128 from (-64,-64). Water is null on dry land.
export type PlanColumn = [
  ground: number,
  water: number | null,
  tree: boolean,
  reserved: boolean,
  leak: boolean,
];
export interface PlanPreview {
  columns: PlanColumn[];
  city?: CityPreview;
  nature?: NaturePreview;
  materials?: (SurfaceMaterial | null)[];
  roads?: boolean[];
  diagnostics?: string[];
  details?: ('plant' | 'decoration' | null)[];
  stats?: {
    recomputedPages: number;
    reusedPages: number;
    painted: number;
    trees: number;
    plants?: number;
    decorations?: number;
  };
}

type Runs = {
  offset: [number, number, number];
  height: number;
  palette: string[];
  runs: [number, number, number, number, number][];
};

const integer = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const u32 = (v: unknown) => integer(v, 0, 0xffff_ffff);
const ring = (v: unknown) =>
  Array.isArray(v) &&
  v.length >= 3 &&
  v.length <= 256 &&
  v.every(
    (p: unknown) => Array.isArray(p) && p.length === 2 && p.every((n) => integer(n, -64, 64)),
  );
export function isWorldPlan(value: unknown): value is PlanDocument {
  const doc = value as PlanDocument;
  const ids = new Set<number>();
  return (
    !!doc &&
    Object.keys(doc).every((k) => ['version', 'seed', 'regions', 'city', 'nature'].includes(k)) &&
    (!Object.hasOwn(doc, 'nature') || isPlanNature(doc.nature)) &&
    (!Object.hasOwn(doc, 'city') || isCityPlan(doc.city)) &&
    doc.version === 1 &&
    u32(doc.seed) &&
    Array.isArray(doc.regions) &&
    doc.regions.length <= 12 &&
    (!doc.city ||
      doc.city.zones.every((z) =>
        doc.regions.some((r) => r?.id === z.regionId && r.kind === 'reserve' && r.enabled),
      )) &&
    doc.regions.every((r) => {
      if (
        !r ||
        Object.keys(r).some((k) => k !== 'graph' && !Object.hasOwn(shape.regions[0]!, k)) ||
        !u32(r.id) ||
        ids.has(r.id)
      )
        return false;
      ids.add(r.id);
      return (
        typeof r.name === 'string' &&
        r.name.trim().length > 0 &&
        [...r.name].length <= 48 &&
        !/[\x00-\x1f\x7f-\x9f]/.test(r.name) &&
        typeof r.enabled === 'boolean' &&
        ['mountain', 'lake', 'forest', 'reserve', 'road', 'material'].includes(r.kind) &&
        (!Object.hasOwn(r, 'graph') || isMaterialGraph(r.graph)) &&
        ['natural', 'bounded', 'exact'].includes(r.boundary) &&
        ring(r.outer) &&
        Array.isArray(r.holes) &&
        r.holes.length <= 16 &&
        r.holes.every(ring) &&
        r.holes.reduce((n, hole) => n + hole.length, r.outer.length) <= 256 &&
        u32(r.seed) &&
        integer(r.deviation, 0, 12) &&
        integer(r.feather, 0, 32) &&
        integer(r.height, 1, 80) &&
        integer(r.level, 40, 120) &&
        integer(r.depth, 1, 32) &&
        integer(r.density, 0, 100)
      );
    })
  );
}

export function riverValleyExample(): PlanDocument {
  if (!isWorldPlan(shape)) throw new Error('河谷示例参数无效');
  return structuredClone(shape);
}

export function parseWorldPlanPreview(value: unknown): PlanPreview {
  const preview = value as PlanPreview;
  if (
    !Array.isArray(preview?.columns) ||
    preview.columns.length !== 128 * 128 ||
    !preview.columns.every(
      (c) =>
        Array.isArray(c) &&
        c.length === 5 &&
        integer(c[0], -2147483648, 2147483647) &&
        (c[1] === null || integer(c[1], c[0] + 1, 2147483647)) &&
        c.slice(2).every((b) => typeof b === 'boolean') &&
        (!c[2] || (!c[3] && c[1] === null)),
    )
  )
    throw new Error('规划地表响应无效');
  if (preview.nature !== undefined && !isNaturePreview(preview.nature))
    throw new Error('地形生态预览无效');
  if (preview.city !== undefined && !isCityPreview(preview.city))
    throw new Error('城市规划预览无效');
  const { materials, roads, diagnostics, stats, details } = preview;
  // Legacy snapshots only contain columns. A partial set of overlays would be misleading.
  if ([materials, roads, diagnostics, stats, details].some((v) => v !== undefined)) {
    const size = preview.columns.length;
    if (
      !Array.isArray(materials) ||
      materials.length !== size ||
      !materials.every((m) => m === null || isSurfaceMaterial(m)) ||
      !Array.isArray(roads) ||
      roads.length !== size ||
      !roads.every((b, i) => typeof b === 'boolean' && !(b && preview.columns[i]![2])) ||
      !Array.isArray(diagnostics) ||
      !diagnostics.every((d) => typeof d === 'string') ||
      !stats ||
      !integer(stats.recomputedPages, 0, 64) ||
      !integer(stats.reusedPages, 0, 64) ||
      stats.recomputedPages + stats.reusedPages > 64 ||
      !integer(stats.painted, 0, size) ||
      !integer(stats.trees, 0, size)
    )
      throw new Error('规划材质或避让信息无效');
    // Older previews contain neither densities nor markers. Never paint guessed positions.
    if (details !== undefined || stats.plants !== undefined || stats.decorations !== undefined) {
      let plants = 0,
        decorations = 0;
      if (details !== undefined) {
        if (!Array.isArray(details) || details.length !== size) throw new Error('地表点缀列数无效');
        for (const [i, item] of details.entries()) {
          if (item === null) continue;
          const [, water, tree, reserved] = preview.columns[i]!;
          if (!materials[i] || roads[i] || water !== null || tree || reserved)
            throw new Error('地表点缀与规划列冲突');
          if (item === 'plant') plants++;
          else if (item === 'decoration') decorations++;
          else throw new Error('地表点缀类型无效');
        }
      }
      if (
        (stats.plants === undefined ? 0 : stats.plants) !== plants ||
        (stats.decorations === undefined ? 0 : stats.decorations) !== decorations
      )
        throw new Error('地表点缀统计与预览不一致');
    }
  }
  return preview;
}

// This generation clock is isolated from saved projects and the district graph.
let serial = 0;
async function request<T>(command: string, doc: PlanDocument): Promise<T> {
  if (!isWorldPlan(doc)) throw new Error('请检查规划参数和轮廓范围');
  if (!isTauri()) throw new Error('请在桌面版运行地形生成');
  const generation = (serial = Math.max(serial + 1, Date.now() * 1000));
  try {
    const value = await invoke<T>(command, { generation, doc });
    if (generation !== serial) throw new Error('规划已变化，请重新预览');
    return value;
  } catch (err) {
    throw err instanceof Error ? err : new Error(String(err));
  }
}
export async function previewWorldPlan(doc: PlanDocument) {
  const result = parseWorldPlanPreview(await request('world_plan_map', doc));
  if (doc.city && !result.city) throw Error('没有收到城市规划结果，请检查桌面版是否支持城市生成。');
  return result;
}
export async function meshWorldPlan(doc: PlanDocument) {
  const mesh = parsePreview(await request('world_plan_mesh', doc));
  if (mesh.edit || mesh.source !== 'demo') throw new Error('规划预览不应包含可写会话');
  return mesh;
}
export function cancelWorldPlan() {
  if (!isTauri() || !serial) return;
  const generation = serial++;
  void invoke('world_plan_cancel', { generation }).catch(() => {
    /* already discarded locally */
  });
}

export function unpackWorldPlan(src: Runs): SceneBlock[] {
  if (
    !src ||
    !Array.isArray(src.offset) ||
    src.offset.length !== 3 ||
    src.offset[0] !== -64 ||
    src.offset[2] !== -64 ||
    !integer(src.offset[1], -2048, 2048) ||
    !integer(src.height, 1, 61) ||
    !Array.isArray(src.palette) ||
    src.palette.length > 8192 ||
    src.palette[0] !== 'minecraft:air' ||
    !Array.isArray(src.runs) ||
    src.runs.length > 1_000_000
  )
    throw new Error('规划副本元数据无效');
  const blocks: SceneBlock[] = [];
  let end = -1;
  for (const span of src.runs) {
    if (!Array.isArray(span) || span.length !== 5) throw new Error('规划副本列无效');
    const [x, z, y, length, index] = span;
    const at = (z * 128 + x) * src.height + y;
    if (
      !integer(x, 0, 127) ||
      !integer(z, 0, 127) ||
      !integer(y, 0, src.height - 1) ||
      !integer(length, 1, src.height - y) ||
      !integer(index, 1, src.palette.length - 1) ||
      typeof src.palette[index] !== 'string' ||
      at < end
    )
      throw new Error('规划副本方块范围无效');
    end = at + length;
    for (let j = 0; j < length; j++) blocks.push({ x, y: y + j, z, state: src.palette[index]! });
  }
  return blocks;
}
export async function worldPlanRuns(doc: PlanDocument) {
  return request<Runs>('world_plan_copy', doc);
}
export async function worldPlanInput(doc: PlanDocument) {
  const src = await worldPlanRuns(doc);
  const { schematicInput } = await import('./blueprints');
  const blocks = unpackWorldPlan(src);
  const schematic = {
    ...createSchematic({ width: 128, height: src.height, length: 128 }, 3465),
    offset: src.offset,
  };
  const bytes = await encodeSchematic(schematic, blocks);
  return schematicInput('河谷规划.schem', bytes);
}
