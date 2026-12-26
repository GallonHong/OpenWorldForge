import type { VoxelPreview } from '@owf/client';
import type { DrawQuad } from './shapes';

const ground =
  /^minecraft:(?:grass_block|grass|dirt|coarse_dirt|stone|gravel|sand|red_sand|snow_block|mud|podzol|clay)$/;

// A proxy can cover a shallow depression only if its original faces form
// a complete 4x4 patch, including a known ring of adjoining terrain. Never
// infer a solid column from just an arbitrary highest point in a building.
export function terrainProxy(
  quads: DrawQuad[],
  palette: VoxelPreview['palette'],
): DrawQuad[] | null {
  if (quads.length < 12) return null;
  const heights = new Int8Array(256).fill(-1);
  const patches = Array.from({ length: 9 }, () => [] as DrawQuad[]);
  for (const q of quads) {
    const [x, y, z, face, depth, width, state] = q;
    const material = palette[state]!;
    if (q.corner || material.layer || !ground.test(material.id) || (face === 2 && y !== 0))
      return null;
    if (face !== 3) continue;
    for (let i = x; i < x + width; i++) {
      for (let j = z; j < z + depth; j++) {
        const key = i * 16 + j;
        if (heights[key] !== -1) return null;
        heights[key] = y;
      }
    }
    const u = (x - 2) >> 2,
      v = (z - 2) >> 2;
    // Keep the outer two cells and any crossing rectangles untouched.
    if (u >= 0 && u < 3 && v >= 0 && v < 3 && x + width <= 6 + 4 * u && z + depth <= 6 + 4 * v)
      patches[3 * u + v]!.push(q);
  }

  const raised = new Int8Array(256).fill(-1);
  const removed = new Set<DrawQuad>();
  const caps: DrawQuad[] = [];
  for (const [index, patch] of patches.entries()) {
    if (patch.length < 3) continue;
    const state = patch[0]![6];
    if (patch.some((q) => q[6] !== state) || patch.reduce((n, q) => n + q[4] * q[5], 0) !== 16)
      continue;
    const y = Math.max(...patch.map((q) => q[1]));
    if (patch.some((q) => q[1] < y - 1)) continue;
    const x = 2 + 4 * Math.floor(index / 3),
      z = 2 + 4 * (index % 3);
    const additions: DrawQuad[] = [[x, y, z, 3, 4, 4, state]];
    // The new cap raises cells by at most one. Bridge to the exact old
    // surface along its perimeter. Existing vertical faces remain in place.
    // Reject unknown neighbours; an absent face can also mean a page cut.
    let complete = true;
    for (let i = 0; i < 4; i++) {
      for (const face of [0, 1, 4, 5]) {
        const a = face === 0 ? x : face === 1 ? x + 3 : x + i;
        const b = face === 4 ? z : face === 5 ? z + 3 : z + i;
        const key = a * 16 + b;
        const neighbour =
          heights[key + (face === 0 ? -16 : face === 1 ? 16 : face === 4 ? -1 : 1)]!;
        if (neighbour < 0) complete = false;
        if (heights[key]! < y && neighbour < y) additions.push([a, y, b, face, 1, 1, state]);
      }
    }
    if (!complete || additions.length >= patch.length) continue;
    for (const q of patch) removed.add(q);
    for (let a = x; a < x + 4; a++)
      for (let b = z; b < z + 4; b++) if (heights[a * 16 + b]! < y) raised[a * 16 + b] = y;
    caps.push(...additions);
  }
  if (!removed.size) return null;
  // Eliminate walls completely buried by a new cap (including skirts
  // shared between adjacent caps). Never split or trim an original face.
  return quads.concat(caps).filter((q) => {
    const [x, y, z, face, u, v] = q;
    if (face === 2 || face === 3) return !removed.has(q);
    const alongX = face >= 4;
    if ((alongX ? v : u) !== 1) return true;
    for (let i = 0; i < (alongX ? u : v); i++) {
      const a = x + (alongX ? i : face === 0 ? -1 : 1);
      const b = z + (alongX ? (face === 4 ? -1 : 1) : i);
      if (a < 0 || a >= 16 || b < 0 || b >= 16 || raised[a * 16 + b] !== y) return true;
    }
    return false;
  });
}
