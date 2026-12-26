import type { Block } from '../../../../packages/client/src/extraction';
import type { XYZ } from '@owf/client';

export function visibleSurface(block: Pick<Block, 'state'>) {
  return !/^minecraft:(?:barrier|light|light_block)(?:\[|$)/.test(block.state);
}

// Descriptive sections over a bounded observation, never an inferred block
// classification. An empty column may be air, a subtracted hole or clipped.
export function surveyArea(
  blocks: readonly Block[],
  min: XYZ,
  size: XYZ,
  crossX?: number,
  crossZ?: number,
) {
  const [x0, y0, z0] = min;
  const [w, h, d] = size;
  const x = crossX ?? x0 + Math.floor(w / 2);
  const z = crossZ ?? z0 + Math.floor(d / 2);
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(z) ||
    x < x0 ||
    z < z0 ||
    x >= x0 + w ||
    z >= z0 + d
  )
    throw Error('断面交点超出授权选区，请使用选区内的世界 X、Z 坐标');
  const top = new Map<number, Block>();
  const key = (a: number, b: number) => a - x0 + (b - z0) * w;
  for (const b of blocks) {
    if (!visibleSurface(b)) continue;
    const i = key(b.x, b.z);
    if ((top.get(i)?.y ?? -Infinity) < b.y) top.set(i, b);
  }
  let water = 0,
    lowest = Infinity,
    highest = -Infinity,
    clipped = 0;
  const materials = new Map<string, number>();
  const name = (s: string) => s.split('[', 1)[0]!;
  for (const b of top.values()) {
    const id = name(b.state);
    materials.set(id, 1 + (materials.get(id) ?? 0));
    if (id === 'minecraft:water' || id === 'minecraft:flowing_water') water++;
    if (b.y === y0 + h - 1) clipped++;
    lowest = Math.min(lowest, b.y);
    highest = Math.max(highest, b.y);
  }
  const strip = (alongX: boolean) => {
    const from = alongX ? x0 : z0;
    const length = alongX ? w : d;
    const runs: Array<[number, number, number | null, string | null]> = [];
    for (let a = from; a < from + length; a++) {
      const b = top.get(alongX ? key(a, z) : key(x, a));
      const prev = runs.at(-1);
      const level = b?.y ?? null,
        id = b ? name(b.state) : null;
      if (prev && prev[2] === level && prev[3] === id) prev[1] = a;
      else runs.push([a, a, level, id]);
    }
    return {
      axis: alongX ? 'X' : 'Z',
      fixed: alongX ? z : x,
      runs: runs.slice(0, 128),
      truncated: runs.length > 128,
    };
  };
  return {
    min,
    size,
    visibleColumns: top.size,
    emptyOrUnknown: w * d - top.size,
    waterColumns: water,
    topY: top.size ? [lowest, highest] : null,
    touchesCeiling: clipped,
    materials: [...materials].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10),
    sectionFields: ['起点', '终点（含）', '表面 Y', '方块 ID'],
    sections: [strip(true), strip(false)],
    note: '仅当前选区最高可见方块，含屋顶和树冠。空列不推断为路面。触顶处可能被截断。',
  };
}

// Pick real visible pixels across occupied bands. Blind sampling in a square
// frame otherwise frequently returns only margins on rivers and long streets.
export function frameSamples(ids: Uint32Array | Int32Array, size: number) {
  const slots = new Map<number, { x: number; y: number; score: number }>();
  for (let i = 0; i < ids.length; i++) {
    if (!ids[i]) continue;
    const x = i % size,
      y = Math.floor(i / size),
      cx = Math.floor((x * 3) / size),
      cy = Math.floor((y * 3) / size),
      key = cx + cy * 3;
    const score = (x - ((cx + 0.5) * size) / 3) ** 2 + (y - ((cy + 0.5) * size) / 3) ** 2;
    if (score < (slots.get(key)?.score ?? Infinity)) slots.set(key, { x, y, score });
  }
  return [...slots.values()].map(({ x, y }) => ({ x, y }));
}
