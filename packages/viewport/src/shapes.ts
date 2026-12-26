import type { Quad, VoxelPreview, XYZ } from '@owf/client';

export type DrawQuad = Quad & { corner?: XYZ };
type Material = VoxelPreview['palette'][number];
type Box = [number, number, number, number, number, number];
const directions = ['east', 'west', 'south', 'north'];

function boxes(m: Material): Box[] {
  const id = m.id.split(':')[1]!;
  const p = m.properties;
  const upper =
    p.half === 'top' ||
    p.type === 'top' ||
    p.top_slot_bit === true ||
    p.top_slot_bit === 1 ||
    p.upside_down_bit === true ||
    p.upside_down_bit === 1 ||
    p['minecraft:vertical_half'] === 'top' ||
    p.vertical_half === 'top';
  const facing = String(
    p.facing ?? directions[Number(p.weirdo_direction ?? p.direction ?? 0)] ?? 'east',
  );
  if (id.endsWith('_stairs')) {
    const lower: Box = upper ? [0, 0.5, 0, 1, 1, 1] : [0, 0, 0, 1, 0.5, 1];
    const shape = String(p.shape ?? 'straight');
    const side = ['north', 'east', 'south', 'west'];
    const index = side.indexOf(facing);
    const turn = side[(index + (shape.endsWith('left') ? 3 : 1)) % 4]!;
    const y = upper ? 0 : 0.5;
    const half = (dir: string): Box => [
      dir === 'east' ? 0.5 : 0,
      y,
      dir === 'south' ? 0.5 : 0,
      dir === 'west' ? 0.5 : 1,
      y + 0.5,
      dir === 'north' ? 0.5 : 1,
    ];
    const top = half(facing);
    const corner = half(turn);
    if (shape.startsWith('outer')) {
      return [
        lower,
        [
          Math.max(top[0], corner[0]),
          y,
          Math.max(top[2], corner[2]),
          Math.min(top[3], corner[3]),
          y + 0.5,
          Math.min(top[5], corner[5]),
        ],
      ];
    }
    if (shape.startsWith('inner')) {
      const other = half(side[(index + 2) % 4]!);
      return [
        lower,
        top,
        [
          Math.max(other[0], corner[0]),
          y,
          Math.max(other[2], corner[2]),
          Math.min(other[3], corner[3]),
          y + 0.5,
          Math.min(other[5], corner[5]),
        ],
      ];
    }
    return [lower, top];
  }
  if (id.endsWith('_slab')) return [upper ? [0, 0.5, 0, 1, 1, 1] : [0, 0, 0, 1, 0.5, 1]];
  if (id.endsWith('carpet')) return [[0, 0, 0, 1, 1 / 16, 1]];
  if (id === 'snow' || id === 'snow_layer') {
    const amount = Number(p.layers ?? Number(p.height ?? 0) + 1);
    return [
      [0, 0, 0, 1, Number.isFinite(amount) ? Math.max(1, Math.min(8, amount)) / 8 : 1 / 8, 1],
    ];
  }
  if (id.endsWith('trapdoor') || id === 'ladder') {
    const d = id === 'ladder' ? 2 / 16 : 3 / 16;
    if (id !== 'ladder' && p.open !== 'true' && p.open !== true && p.open_bit !== true)
      return [upper ? [0, 1 - d, 0, 1, 1, 1] : [0, 0, 0, 1, d, 1]];
    return [
      [
        facing === 'west' ? 1 - d : 0,
        0,
        facing === 'north' ? 1 - d : 0,
        facing === 'east' ? d : 1,
        1,
        facing === 'south' ? d : 1,
      ],
    ];
  }
  const fence = id.endsWith('fence');
  const r = fence ? 2 / 16 : 1 / 16;
  const result: Box[] = [[0.5 - r, 0, 0.5 - r, 0.5 + r, 1, 0.5 + r]];
  const linked = directions.filter((d) => p[d] === true || p[d] === 'true');
  if (!fence && !linked.length && !directions.some((d) => d in p)) linked.push('east', 'west');
  for (const dir of linked) {
    for (const y of fence ? [0.375, 0.75] : [0]) {
      const a = fence ? 1 / 16 : r;
      result.push([
        dir === 'west' ? 0 : dir === 'east' ? 0.5 + r : 0.5 - a,
        y,
        dir === 'north' ? 0 : dir === 'south' ? 0.5 + r : 0.5 - a,
        dir === 'east' ? 1 : dir === 'west' ? 0.5 - r : 0.5 + a,
        y + (fence ? 3 / 16 : 1),
        dir === 'south' ? 1 : dir === 'north' ? 0.5 - r : 0.5 + a,
      ]);
    }
  }
  return result;
}

export function shapeFaces(cell: [number, number, number, number], m: Material): DrawQuad[] {
  const output: DrawQuad[] = [];
  const parts = boxes(m);
  for (const b of parts) {
    for (let f = 0; f < 6; f++) {
      const axis = f >> 1,
        u = (axis + 1) % 3,
        v = (axis + 2) % 3;
      const plane = b[axis + 3 * (f % 2)]!;
      if (
        parts.some(
          (other) =>
            other !== b &&
            other[axis + 3 * (1 - (f % 2))] === plane &&
            other[u]! <= b[u]! &&
            other[u + 3]! >= b[u + 3]! &&
            other[v]! <= b[v]! &&
            other[v + 3]! >= b[v + 3]!,
        )
      )
        continue;
      const corner: XYZ = [b[0], b[1], b[2]];
      corner[axis] = plane;
      const q: DrawQuad = [
        cell[0],
        cell[1],
        cell[2],
        f,
        b[u + 3]! - b[u]!,
        b[v + 3]! - b[v]!,
        cell[3],
      ];
      q.corner = corner;
      output.push(q);
    }
  }
  return output;
}
