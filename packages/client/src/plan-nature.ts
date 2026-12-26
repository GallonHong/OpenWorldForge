import type { GridPoint, PlanDocument, PlanRegion } from './world-plan';

export type NaturePoint = [number, number, number];
export type PlanSweep = {
  mode: 'cut' | 'fill';
  curve: 'linear' | 'smooth';
  points: NaturePoint[];
  radius: number;
  clearance: number;
  material: 'stone' | 'andesite' | 'dirt';
};
export type PlanNature = {
  bindings: { forest: number; mountain: number; origin: GridPoint }[];
  keep: NaturePoint[];
  locks: number[];
  reeds: number;
  sweep?: PlanSweep;
};
export type NaturePreview = {
  reeds: number[];
  pinned: number[];
  footprint: number[];
  risks: number[];
  conflicts: string[];
  cut: number;
  filled: number;
  bottom: number;
};

function fields(value: unknown, keys: string[]) {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((k) => keys.includes(k))
  );
}
const int = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const id = (v: unknown) => int(v, 0, 0xffffffff);
const point = (p: unknown) =>
  Array.isArray(p) &&
  p.length === 3 &&
  int(p[0], -64, 63) &&
  int(p[1], -2048, 2048) &&
  int(p[2], -64, 63);
function sweep(value: unknown) {
  const s = value as PlanSweep;
  return (
    fields(s, ['mode', 'curve', 'points', 'radius', 'clearance', 'material']) &&
    ['cut', 'fill'].includes(s.mode) &&
    ['linear', 'smooth'].includes(s.curve) &&
    ['stone', 'andesite', 'dirt'].includes(s.material) &&
    int(s.radius, 1, 8) &&
    int(s.clearance, 1, 16) &&
    Array.isArray(s.points) &&
    s.points.length >= 2 &&
    s.points.length <= 16 &&
    s.points.every(point)
  );
}
export function isPlanNature(value: unknown): value is PlanNature {
  const n = value as PlanNature;
  return (
    fields(n, ['bindings', 'keep', 'locks', 'reeds', 'sweep']) &&
    int(n.reeds, 0, 100) &&
    Array.isArray(n.keep) &&
    n.keep.length <= 64 &&
    n.keep.every(point) &&
    new Set(n.keep.map(([x, , z]) => x + 128 * z)).size === n.keep.length &&
    Array.isArray(n.locks) &&
    n.locks.length <= 12 &&
    n.locks.every(id) &&
    new Set(n.locks).size === n.locks.length &&
    Array.isArray(n.bindings) &&
    n.bindings.length <= 12 &&
    n.bindings.every(
      (b) =>
        fields(b, ['forest', 'mountain', 'origin']) &&
        id(b.forest) &&
        id(b.mountain) &&
        b.forest !== b.mountain &&
        Array.isArray(b.origin) &&
        b.origin.length === 2 &&
        b.origin.every((v) => int(v, -64, 64)),
    ) &&
    new Set(n.bindings.map((b) => b.forest)).size === n.bindings.length &&
    (!Object.hasOwn(n, 'sweep') || sweep(n.sweep))
  );
}
export function isNaturePreview(value: unknown): value is NaturePreview {
  const n = value as NaturePreview;
  return (
    fields(n, ['reeds', 'pinned', 'footprint', 'risks', 'conflicts', 'cut', 'filled', 'bottom']) &&
    [n.reeds, n.pinned, n.footprint, n.risks].every(
      (a) =>
        Array.isArray(a) &&
        a.length <= 16384 &&
        a.every((i) => int(i, 0, 16383)) &&
        new Set(a).size === a.length,
    ) &&
    n.pinned.length <= 64 &&
    int(n.cut, 0, 65536) &&
    int(n.filled, 0, 65536) &&
    !(n.cut && n.filled) &&
    int(n.bottom, -2048, 2048) &&
    Array.isArray(n.conflicts) &&
    n.conflicts.length <= 128 &&
    n.conflicts.every((m) => typeof m === 'string' && m.length <= 512)
  );
}

// Bound regions are still stored in their original frame. Only the native
// preview and read-only overlays use the mountain's current first vertex.
export function projectedRegions(doc: PlanDocument): PlanRegion[] {
  if (!doc.nature?.bindings.length) return doc.regions;
  return doc.regions.map((r) => {
    const binding = doc.nature?.bindings.find((b) => b.forest === r.id);
    const origin = binding && doc.regions.find((m) => m.id === binding.mountain)?.outer[0];
    if (!binding || !origin || r.kind !== 'forest') return r;
    const move = (ring: GridPoint[]): GridPoint[] =>
      ring.map(([x, z]) => [x + origin[0] - binding.origin[0], z + origin[1] - binding.origin[1]]);
    return { ...r, outer: move(r.outer), holes: r.holes.map(move) };
  });
}
