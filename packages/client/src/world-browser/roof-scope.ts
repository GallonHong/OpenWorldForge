import { chunkKey } from './coords';
import { type BrowserTile, type DesktopWorld } from './desktop';
import { selectionSize, type ExtractionSelection } from './extraction';
import { AIR, built, type Point2 } from './surface-atlas';

export interface RoofScope {
  selection: ExtractionSelection;
  ground: number;
  top: number;
  roofColumns: number;
  addedWindows: number;
}
type Column = { y: number; material: boolean };
const disallowed =
  /(?:^|_)(?:leaves\d*|log|stem|vine|water|lava|grass_block|flower|bush|sapling|tall_grass|short_grass|snow|dirt|sand|gravel)$/;
const excluded =
  /(?:^|_)(?:leaves\d*|log|vine|water|lava|flower|bush|sapling|tall_grass|short_grass)$/;
const directions = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

// Only sample exact height columns. The coarse atlas is deliberately not an
// input. Missing terrain at an edge requests context, never an inferred gap.
function outline(seed: Point2, tiles: Map<string, BrowserTile>, radius: number) {
  const [x, z] = seed;
  const column = (u: number, v: number): Column | undefined => {
    const t = tiles.get(chunkKey(Math.floor(u / 16), Math.floor(v / 16)));
    const j = (u & 15) + 16 * (v & 15);
    if (t?.status !== 'loaded' || !Number.isInteger(t.top[j]) || t.top[j] === AIR || !t.blocks[j])
      return;
    const id = t.blocks[j]!.split(':').at(-1)!;
    if (excluded.test(id)) return;
    return { y: t.top[j]!, material: built.test(id) };
  };
  const start = column(x, z);
  const source = tiles.get(chunkKey(Math.floor(x / 16), Math.floor(z / 16)));
  const id = source?.blocks[(x & 15) + 16 * (z & 15)]?.split(':').at(-1);
  if (!start || !id || disallowed.test(id)) throw Error('请点在可见屋面上，避开水、树冠和空地。');
  const levels: number[] = [];
  // Look for support below the selected roof, not the lowest block in town.
  for (let dz = -radius; dz <= radius; dz++)
    for (let dx = -radius; dx <= radius; dx++) {
      const r = Math.max(Math.abs(dx), Math.abs(dz));
      if (r < 4 || r % 4 !== 0) continue;
      const near = column(x + dx, z + dz);
      if (near && near.y <= start.y - 3) levels.push(near.y);
    }
  if (levels.length < 12) return;
  levels.sort((a, b) => a - b);
  const base = levels[Math.floor(levels.length * 0.35)]!;
  const high = (u: number, v: number) => (column(u, v)?.y ?? -Infinity) >= base + 3;
  // Require support in a 2×2 neighbourhood so a single lamp or one-block
  // span cannot grow the footprint across a road into another roof.
  const core = (u: number, v: number) => {
    if (!high(u, v)) return false;
    for (const du of [-1, 1])
      for (const dv of [-1, 1])
        if (high(u + du, v) && high(u, v + dv) && high(u + du, v + dv)) return true;
    return false;
  };
  if (!core(x, z)) throw Error('落点附近没有连续屋面，请换到屋顶内侧。');
  const footprint: Point2[] = [[x, z]];
  const seen = new Set<string>([chunkKey(x, z)]);
  const street: number[] = [];
  const slopes = [0, 0, 0, 0];
  let left = x,
    right = x,
    north = z,
    south = z,
    top = start.y,
    materials = 0;
  for (let i = 0; i < footprint.length; i++) {
    const [u, v] = footprint[i]!;
    if (Math.max(Math.abs(u - x), Math.abs(v - z)) >= radius - 2) return;
    left = Math.min(left, u);
    right = Math.max(right, u);
    north = Math.min(north, v);
    south = Math.max(south, v);
    const at = column(u, v)!;
    top = Math.max(top, at.y);
    if (at.material) materials++;
    for (const [side, [du, dv]] of directions.entries()) {
      const a = u + du,
        b = v + dv,
        key = chunkKey(a, b);
      if (seen.has(key)) continue;
      seen.add(key);
      const neighbor = column(a, b);
      if (!neighbor) continue;
      if (core(a, b)) footprint.push([a, b]);
      else if (neighbor.y <= base + 2) {
        street.push(neighbor.y);
        slopes[side] = slopes[side]! + 1;
      }
    }
  }
  if (right - left < 2 || south - north < 2 || footprint.length < 9 || materials < 4)
    throw Error('连续屋面或人工材料证据不足，请手动框选。');
  if (street.length < 8 || slopes.filter((n) => n > 0).length < 3) return;
  street.sort((a, b) => a - b);
  const ground = street[Math.floor(street.length * 0.2)]!;
  if (start.y - ground < 3) return;
  // Leave space on every side for the voxel recognizer to verify the perimeter.
  // Empty/missing columns are not silently used as evidence of a closed edge.
  for (let v = north - 2; v <= south + 2; v++)
    for (let u = left - 2; u <= right + 2; u++) {
      const t = tiles.get(chunkKey(Math.floor(u / 16), Math.floor(v / 16)));
      if (t?.status !== 'loaded' || t.top.length !== 256) return;
      if (t.diagnostic) throw Error('拟选区域含仅浏览区块，请手动避开冲突区域。');
    }
  const selection: ExtractionSelection = {
    bounds: [
      [left - 2, ground - 8, north - 2],
      [right + 2, top + 2, south + 2],
    ],
    subtract: [],
  };
  try {
    selectionSize(selection);
  } catch {
    throw Error(
      `连片范围约 ${right - left + 5} × ${top - ground + 11} × ${south - north + 5} 格，超过单框预算。请分栋或分层，未截短候选。`,
    );
  }
  return { selection, ground, top, roofColumns: footprint.length };
}

export async function suggestRoof(
  reader: Pick<DesktopWorld, 'scanWindow'>,
  seed: Point2,
  signal: AbortSignal,
): Promise<RoofScope> {
  const [x, z] = seed;
  if (!seed.every((v) => Number.isInteger(v) && Math.abs(v) <= 29999984))
    throw Error('落点超出世界范围');
  const tiles = new Map<string, BrowserTile>();
  let addedWindows = 0;
  for (const ring of [0, 1]) {
    for (let b = -ring; b <= ring; b++)
      for (let a = -ring; a <= ring; a++) {
        if (Math.max(Math.abs(a), Math.abs(b)) !== ring) continue;
        signal.throwIfAborted();
        const u = x + a * 48,
          v = z + b * 48;
        if (Math.abs(u) > 29999984 || Math.abs(v) > 29999984) continue;
        const window = await reader.scanWindow(u, v, signal);
        signal.throwIfAborted();
        for (const tile of window) tiles.set(chunkKey(tile.chunkX, tile.chunkZ), tile);
        addedWindows++;
      }
    const result = outline(seed, tiles, ring ? 64 : 16);
    if (result) return { ...result, addedWindows };
  }
  throw Error('未找到完整的周边街面，可能是连排、超大建筑或相邻数据不完整。请手动框选。');
}
