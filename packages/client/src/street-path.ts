import type { StreetPoint } from './district';

/** Keep the anchor in world space and project the second socket onto the dominant axis. */
export function bridgeAnchors(from: StreetPoint, to: StreetPoint): StreetPoint[] {
  const x = Math.round(from[0]),
    z = Math.round(from[1]);
  const dx = Math.round(to[0]) - x,
    dz = Math.round(to[1]) - z;
  if (!dx && !dz) return [];
  return [[x, z], Math.abs(dx) >= Math.abs(dz) ? [x + dx, z] : [x, z + dz]];
}

// Convert a hand-drawn guide to a few world-space waypoints, preserving
// bends. The Rust corridor solver is the sole authority on actual road cells.
export function streetAnchors(samples: StreetPoint[]): StreetPoint[] {
  if (samples.length < 2) return [];
  const pts: StreetPoint[] = samples.map(([x, z]) => [Math.round(x), Math.round(z)]);
  const indices = new Set([0, pts.length - 1]);
  const stack = [[0, pts.length - 1]];
  while (stack.length && indices.size <= 16) {
    const [i, j] = stack.pop() as [number, number];
    const [x, z] = pts[i]!,
      dx = pts[j]![0] - x,
      dz = pts[j]![1] - z;
    let best = 2.25,
      index = -1;
    for (let k = i + 1; k < j; k++) {
      const [a, b] = pts[k]!;
      const t = Math.min(1, Math.max(0, ((a - x) * dx + (b - z) * dz) / (dx * dx + dz * dz || 1)));
      const d = (a - x - t * dx) ** 2 + (b - z - t * dz) ** 2;
      if (d > best) {
        best = d;
        index = k;
      }
    }
    if (index > 0) {
      indices.add(index);
      stack.push([i, index], [index, j]);
    }
  }
  return [...indices]
    .sort((a, b) => a - b)
    .map((i) => pts[i]!)
    .filter((p, i, all) => i === 0 || p[0] !== all[i - 1]![0] || p[1] !== all[i - 1]![1]);
}
