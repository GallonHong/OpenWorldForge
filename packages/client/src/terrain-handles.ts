import type {
  TerrainAction,
  TerrainObjectState,
  TerrainStrokeInput,
  TerrainFalloff,
} from './terrain';

export type RidgeMode = 'draw' | 'shift' | 'endpoint' | 'foot' | 'summit';
type Point = [number, number];
export function nearest(points: Point[], start: Point) {
  let selected = -1,
    best = Infinity;
  for (const [i, p] of points.entries()) {
    const d = Math.hypot(p[0] - start[0], p[1] - start[1]);
    if (d < best) {
      selected = i;
      best = d;
    }
  }
  return selected;
}
export function ridgeIntent(
  mode: RidgeMode,
  stroke: TerrainStrokeInput & { dragY?: number },
  ridge: TerrainObjectState | undefined,
  brush: { radius: number; falloff: TerrainFalloff; name: string },
): TerrainAction {
  const { start, end } = stroke;
  if (mode === 'draw')
    return {
      op: 'addObject',
      name: brush.name,
      start,
      end,
      radius: Math.max(2, brush.radius),
      strength: 1,
      falloff: brush.falloff,
      blend: { mode: 'offset', amount: 4 },
    };
  if (!ridge || ridge.locked || ridge.hidden || !ridge.enabled)
    throw Error('请选择未锁定、已启用且可见的山脊');
  const { id } = ridge;
  if (mode === 'shift')
    return { op: 'moveObject', id, delta: [end[0] - start[0], end[1] - start[1]] };
  if (mode === 'endpoint')
    return nearest([ridge.start, ridge.end], start) === 0
      ? { op: 'updateObject', id, start: end }
      : { op: 'updateObject', id, end };
  if (mode === 'summit') {
    const dy = Math.round((stroke.dragY ?? 0) / 8);
    const b = ridge.blend;
    if (b.mode === 'smooth') throw Error('平滑图层没有独立峰高');
    const blend =
      b.mode === 'offset'
        ? { ...b, amount: Math.max(1, Math.min(80, b.amount + dy)) }
        : { ...b, target: Math.max(-4096, Math.min(4096, b.target + dy)) };
    return { op: 'updateObject', id, blend };
  }
  const [x, z] = ridge.start,
    dx = ridge.end[0] - x,
    dz = ridge.end[1] - z;
  const t = Math.max(
    0,
    Math.min(1, ((end[0] - x) * dx + (end[1] - z) * dz) / (dx * dx + dz * dz || 1)),
  );
  const radius = Math.hypot(end[0] - x - t * dx, end[1] - z - t * dz);
  return { op: 'updateObject', id, radius: Math.max(1, Math.min(64, Math.round(radius * 2) / 2)) };
}
