import { slopePreset } from '@owf/client';
import type { GridPoint, PlanDocument, PlanKind, PlanRegion } from './types';

export const SIZE = 128;
export const EDGE = SIZE / 2;
export const MAX_REGIONS = 12;
export const MAX_VERTICES = 256;
export const MAX_SEED = 0xffffffff;
export const labels = {
  mountain: '山脉',
  lake: '湖泊',
  forest: '原始森林',
  reserve: '城镇预留',
  road: '道路避让',
  material: '材质笔刷',
};

export function createRegion(doc: PlanDocument, kind: PlanKind, outer: GridPoint[]): PlanRegion {
  let id = 1;
  while (doc.regions.some((r) => r.id === id)) id++;
  const fixed = kind === 'reserve' || kind === 'road';
  return {
    id,
    name: labels[kind] + ' ' + id,
    enabled: true,
    kind,
    outer,
    holes: [],
    boundary: fixed ? 'exact' : 'bounded',
    deviation: 4,
    feather: fixed ? 0 : 6,
    seed: id,
    height: 36,
    level: 64,
    depth: 7,
    density: 55,
    ...(kind === 'material' ? { graph: slopePreset() } : {}),
  };
}

// Vertices snap to edges. Sampling uses the containing column, including on the east/south rim.
export function locate(rect: DOMRect, clientX: number, clientY: number) {
  const x = Math.max(-EDGE, Math.min(EDGE, ((clientX - rect.left) * SIZE) / rect.width - EDGE));
  const z = Math.max(-EDGE, Math.min(EDGE, ((clientY - rect.top) * SIZE) / rect.height - EDGE));
  const vertex: GridPoint = [Math.round(x) || 0, Math.round(z) || 0];
  const column: GridPoint = [Math.min(EDGE - 1, Math.floor(x)), Math.min(EDGE - 1, Math.floor(z))];
  return { vertex, column, index: (column[1] + EDGE) * SIZE + column[0] + EDGE };
}

export type Handle = { ring: number; index: number };

export function moved(
  region: PlanRegion,
  start: GridPoint,
  end: GridPoint,
  handle?: Handle,
): PlanRegion {
  const rings = [region.outer, ...region.holes];
  let dx = end[0] - start[0],
    dz = end[1] - start[1];
  // Keep a gesture rigid at the window edge, including any holes.
  for (const [r, ring] of rings.entries()) {
    for (const [i, [x, z]] of ring.entries()) {
      if (handle && (handle.ring !== r || handle.index !== i)) continue;
      dx = Math.max(-EDGE - x, Math.min(EDGE - x, dx));
      dz = Math.max(-EDGE - z, Math.min(EDGE - z, dz));
    }
  }
  if (!dx && !dz) return region;
  const change = rings.map((ring, r) =>
    ring.map(([x, z], i): GridPoint =>
      !handle || (handle.ring === r && handle.index === i) ? [x + dx, z + dz] : [x, z],
    ),
  );
  return { ...region, outer: change[0]!, holes: change.slice(1) };
}

export type Snapshot = { doc: PlanDocument; selection?: number };
export type DraftHistory = { past: Snapshot[]; now: Snapshot; future: Snapshot[] };

// Only edit this dialog's input document. Session history belongs to the Rust editor.
export function record(state: DraftHistory, now: Snapshot): DraftHistory {
  return { past: [...state.past.slice(-63), state.now], now, future: [] };
}
export function travel(state: DraftHistory, redo: boolean): DraftHistory {
  const { past, now, future } = state;
  if (redo && future.length)
    return { past: [...past, now], now: future[0]!, future: future.slice(1) };
  if (!redo && past.length)
    return { past: past.slice(0, -1), now: past.at(-1)!, future: [now, ...future] };
  return state;
}
