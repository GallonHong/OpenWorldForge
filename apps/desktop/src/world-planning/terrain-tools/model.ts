import { projectedRegions, type PlanNature, type NaturePoint, type PlanSweep } from '@owf/client';
import type { PlanDocument, PlanPreview, GridPoint, PlanRegion } from '../types';
import { createRegion, MAX_REGIONS } from '../plan-edit';

export const defaults = (): PlanNature => ({ bindings: [], keep: [], locks: [], reeds: 0 });
export const inside = ([x, z]: GridPoint) => x >= -64 && x <= 64 && z >= -64 && z <= 64;
export const slot = ([x, z]: GridPoint) => x + 64 + 128 * (z + 64);
export const coords = (i: number): GridPoint => [(i % 128) - 64, Math.floor(i / 128) - 64];

export function westBank(doc: PlanDocument): PlanDocument | undefined {
  // Keep all authored city inputs, road masks and reserves. Never assign a
  // practice plaza as a city zone or reuse an existing zone identifier.
  const keep = doc.regions.filter((r) => doc.city || r.kind === 'road' || r.kind === 'reserve');
  if (keep.length + 5 > MAX_REGIONS) return;
  const out: PlanDocument = { ...doc, regions: [...keep] };
  const box = (x: number, z: number, w: number, d: number): GridPoint[] => [
    [x, z],
    [x + w, z],
    [x + w, z + d],
    [x, z + d],
  ];
  function add(
    kind: PlanRegion['kind'],
    name: string,
    outer: GridPoint[],
    change: Partial<PlanRegion> = {},
  ) {
    const r: PlanRegion = {
      ...createRegion(out, kind, outer),
      name,
      boundary: 'exact',
      deviation: 0,
      feather: 0,
      ...change,
    };
    out.regions.push(r);
    return r;
  }
  const mountain = add('mountain', '西岸山脊', box(-20, -49, 22, 27), { height: 22 });
  add('forest', '西岸固定林', box(-59, -36, 47, 38), { holes: [box(-44, -29, 7, 8)], density: 88 });
  const forest = add('forest', '随山林', box(-18, -36, 17, 12), { density: 90 });
  add('lake', '林下湖', box(-55, 8, 23, 18), { feather: 4, level: 66, depth: 4 });
  add('reserve', '湖滨广场', box(-49, 19, 12, 15));
  const prior = doc.city && doc.nature ? doc.nature : defaults();
  const bindings = [
    ...prior.bindings,
    { mountain: mountain.id, forest: forest.id, origin: mountain.outer[0]! },
  ];
  out.nature = { ...prior, reeds: 100, bindings };
  return out;
}

// Switching to world-space preserves the displayed location, rather than
// snapping the forest back to its old position on the next evaluation.
export function bindForest(doc: PlanDocument, forest: number, mountain?: number): PlanDocument {
  const n = doc.nature ?? defaults();
  const bindings = n.bindings.filter((b) => b.forest !== forest);
  const target = doc.regions.find((r) => r.id === mountain && r.kind === 'mountain');
  if (target) bindings.push({ forest, mountain: target.id, origin: target.outer[0]! });
  const actual = projectedRegions(doc).find((r) => r.id === forest);
  const regions = doc.regions.map((r) =>
    r.id === forest && actual?.outer.every(inside) ? actual : r,
  );
  return { ...doc, regions, nature: { ...n, bindings } };
}

export function moveMountain(doc: PlanDocument, id: number, dx: number) {
  const shift = (ring: GridPoint[]): GridPoint[] => ring.map(([x, z]) => [x + dx, z]);
  const regions = doc.regions.map((r) =>
    r.id === id && r.kind === 'mountain'
      ? { ...r, outer: shift(r.outer), holes: r.holes.map(shift) }
      : r,
  );
  const next = { ...doc, regions };
  return projectedRegions(next).every(
    (r) => r.outer.every(inside) && r.holes.every((h) => h.every(inside)),
  )
    ? next
    : undefined;
}

// Stretch the same editable rings, anchoring the southern edge. No terrain
// samples are synthesized here. Region validity and the water line stay native.
export function extendLake(lake: PlanRegion): PlanRegion | undefined {
  if (lake.kind !== 'lake' || !lake.enabled) return;
  const z = lake.outer.map((p) => p[1]);
  const north = Math.min(...z),
    south = Math.max(...z);
  if (north - 8 < -64 || north === south) return;
  const stretch = (ring: GridPoint[]): GridPoint[] =>
    ring.map(([x, v]) => [x, v - Math.round((8 * (south - v)) / (south - north))]);
  const result = { ...lake, outer: stretch(lake.outer), holes: lake.holes.map(stretch) };
  return result.holes.every((r) => r.every(inside)) ? result : undefined;
}

/** Describe the observed neighbours of a risk already flagged by Rust. */
export function riskAt(preview: PlanPreview, i: number) {
  if (!preview.columns[i]?.[4]) return;
  const [x, z] = coords(i),
    level = preview.columns[i]![1];
  if (level === null) return '此列没有统一水面，请检查相交湖区的水位。';
  const neighbours: GridPoint[] = [
    [x - 1, z],
    [x + 1, z],
    [x, z - 1],
    [x, z + 1],
  ];
  const lower = neighbours
    .filter(([a, b]) => a >= -64 && a < 64 && b >= -64 && b < 64)
    .flatMap((p) => {
      const [ground, water] = preview.columns[slot(p)]!;
      return ground < level && water !== level
        ? ['X ' + p[0] + ' Z ' + p[1] + ' 地面 Y ' + ground]
        : [];
    });
  return (
    '本列水面 Y ' +
    level +
    '。' +
    (lower.length ? '较低邻列 ' + lower.join('、') + '。' : '请检查窗口边界和相邻湖区水位。')
  );
}

export function nearestTree(preview: PlanPreview, keep: NaturePoint[], picked: GridPoint) {
  let best: NaturePoint | undefined,
    distance = Infinity;
  for (const [i, [y, , tree]] of preview.columns.entries()) {
    if (!tree) continue;
    const [x, z] = coords(i);
    if (keep.some(([a, , b]) => x === a && z === b)) continue;
    const d = (picked[0] - x) ** 2 + (picked[1] - z) ** 2;
    if (d < distance) {
      distance = d;
      best = [x, y, z];
    }
  }
  return best;
}

export function movePath(s: PlanSweep, axis: 0 | 1 | 2, delta: number) {
  const points = s.points.map((p) => {
    const q: NaturePoint = [...p];
    q[axis] += delta;
    return q;
  });
  if (points.some(([x, y, z]) => x < -64 || x > 63 || z < -64 || z > 63 || y < -2048 || y > 2048))
    return;
  return { ...s, points };
}

/** Split the longest available span without inserting a duplicate control point. */
export function insertMidpoint(points: NaturePoint[]) {
  if (points.length >= 16) return;
  let longest = 0,
    result: NaturePoint[] | undefined;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!,
      b = points[i]!;
    const length = Math.hypot(...a.map((v, k) => v - b[k]!));
    if (length <= longest) continue;
    const p = a.map((v, k) => Math.round((v + b[k]!) / 2)) as NaturePoint;
    if (points.some((q) => q.every((v, k) => v === p[k]))) continue;
    longest = length;
    result = [...points.slice(0, i), p, ...points.slice(i)];
  }
  return result;
}

// Suggest an initial section in a dry strip. The native sweep still evaluates
// the exact 3D footprint and may refuse the proposal (e.g. a locked plaza).
export function suggestPath(
  preview: PlanPreview,
  mode: PlanSweep['mode'],
  picked: GridPoint = [0, -42],
): PlanSweep | undefined {
  let points: NaturePoint[] | undefined;
  let best = Infinity;
  const width = mode === 'fill' ? 4 : 9;
  const floor = Math.min(...preview.columns.map((c) => c[0])) - 2;
  const blocked = new Uint8Array(128 * 128);
  const reeds = new Set(preview.nature?.reeds);
  for (const [i, [, water, tree, reserved, risk]] of preview.columns.entries()) {
    if (
      water !== null ||
      tree ||
      reserved ||
      risk ||
      preview.roads?.[i] ||
      preview.details?.[i] ||
      reeds.has(i)
    )
      blocked[i] = 1;
    if (tree) {
      const [x, z] = coords(i);
      for (let a = Math.max(-64, x - 1); a <= Math.min(63, x + 1); a++)
        for (let b = Math.max(-64, z - 1); b <= Math.min(63, z + 1); b++) blocked[slot([a, b])] = 1;
    }
  }
  for (let z = -62; z <= 61; z++)
    for (let x = -62; x + width <= 61; x++) {
      const distance = (x + width / 2 - picked[0]) ** 2 + (z - picked[1]) ** 2;
      if (distance >= best) continue;
      const heights: number[] = [];
      let ok = true;
      for (let a = x - 1; a <= x + width + 1 && ok; a++)
        for (let b = z - 1; b <= z + 1; b++) {
          const i = slot([a, b]);
          if (blocked[i]) {
            ok = false;
            break;
          }
          heights.push(preview.columns[i]![0]);
        }
      if (!ok) continue;
      const low = Math.min(...heights),
        high = Math.max(...heights);
      let y = low - 2,
        penalty = 30000;
      if (mode === 'fill') {
        if (preview.columns[slot([x, z])]![0] !== low) continue;
        y = low + 1;
        penalty = high === low ? 0 : 900;
      } else if (high - low >= 4) {
        const left = preview.columns[slot([x, z])]![0],
          right = preview.columns[slot([x + width, z])]![0];
        const entrance = [Math.min(left, right) + 2, Math.floor((left + right) / 2)].find((v) =>
          heights.every((h) => Math.abs(h - v) >= 2),
        );
        if (Math.abs(left - right) >= 4 && entrance !== undefined) {
          y = entrance;
          penalty = 0;
        }
      }
      if (y <= floor + 1 || distance + penalty >= best) continue;
      best = distance + penalty;
      points = [
        [x, y, z],
        [x + width, y, z],
      ];
    }
  return points
    ? { points, curve: 'smooth', mode, radius: 1, clearance: 3, material: 'stone' }
    : undefined;
}
