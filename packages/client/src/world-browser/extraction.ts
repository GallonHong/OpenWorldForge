import type { Brush, XYZ } from '../voxels';
import type { WorldSourceDescriptor } from './types';

export type ExtractionBox = [XYZ, XYZ];
export interface ExtractionSelection {
  bounds: ExtractionBox;
  subtract: ExtractionBox[];
}

/** Relative index = x + sizeX * (z + sizeZ * y). Palette zero is explicit air.
 * Holes do not appear in cells. Unknown pages never yield an extraction. */
export interface WorldExtraction {
  source: WorldSourceDescriptor;
  dataVersion?: number;
  /** Content identity of the selected source window, independent of directory. */
  fingerprint: string;
  min: XYZ;
  size: XYZ;
  palette: Brush[];
  cells: [number, number][];
  holes: number[];
  /** Java only. Relative index and base64-encoded Archivox block entity NBT. */
  entities?: [number, string][];
}

export interface WindowBookmark {
  version: 1;
  center: [number, number];
  selection: ExtractionSelection;
  fingerprint: string;
}

const bounded = (p: unknown, length: number): p is number[] =>
  Array.isArray(p) &&
  p.length === length &&
  p.every((n) => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647);

export function selectionSize({ bounds, subtract }: ExtractionSelection): XYZ {
  const validBox = (v: unknown): v is ExtractionBox =>
    Array.isArray(v) &&
    v.length === 2 &&
    bounded(v[0], 3) &&
    bounded(v[1], 3) &&
    v[0].every((n: number, k: number) => n <= v[1][k]);
  if (
    !validBox(bounds) ||
    !Array.isArray(subtract) ||
    subtract.length > 63 ||
    !subtract.every(validBox)
  )
    throw new Error('请填写有效的起止坐标，最多扣除 63 个范围');
  const [a, b] = bounds;
  if (subtract.some(([c, d]) => c.some((v, k) => v < a[k]! || d[k]! > b[k]!)))
    throw new Error('扣除范围须位于选区内');
  const size = a.map((v, k) => b[k]! - v + 1) as XYZ;
  if (size[1] > 512 || size[0] * size[1] * size[2] > 65536 || size[0] > 128 || size[2] > 128)
    throw new Error('选区最多 65,536 格，水平各轴最多 128 格，高度最多 512 格');
  if ([a[0], a[2], b[0], b[2]].some((v) => Math.abs(v) > 30_000_000))
    throw new Error('选区超出世界坐标范围');
  return size;
}

/** Windows are aligned to the minimum selected chunk, not the camera. */
export function outsideWindow([x, z]: [number, number], { bounds }: ExtractionSelection) {
  const cx = Math.floor(x / 16),
    cz = Math.floor(z / 16);
  return bounds.some(
    ([bx, , bz]) =>
      Math.abs(Math.floor(bx / 16) - cx) > 1 || Math.abs(Math.floor(bz / 16) - cz) > 1,
  );
}

export function parseBookmark(text: string): WindowBookmark {
  if (text.length > 16384) throw new Error('选区记录过大');
  const value = JSON.parse(text);
  if (
    value?.version !== 1 ||
    !bounded(value.center, 2) ||
    value.center.some((v: number) => Math.abs(v) > 29999984) ||
    typeof value.fingerprint !== 'string' ||
    !/^[0-9a-f]{64}$/.test(value.fingerprint) ||
    !value.selection
  )
    throw new Error('原窗口记录损坏，请重新选择');
  selectionSize(value.selection);
  return value;
}

export type Extracted = Omit<WorldExtraction, 'source' | 'fingerprint'>;
export type ObservedWindow = Extracted & { blocked: [number, string][] };
export function validateExtraction(data: Extracted, selection: ExtractionSelection) {
  if ('blocked' in data) throw new Error('只读观察不能作为提取结果');
  validateSlots(data, selection, []);
}
export function validateObservation(data: ObservedWindow, selection: ExtractionSelection) {
  if (!Array.isArray(data.blocked)) throw new Error('只读观察缺少阻挡记录');
  validateSlots(data, selection, data.blocked);
}
function validateSlots(
  data: Extracted,
  selection: ExtractionSelection,
  blocked: [number, string][],
) {
  const expected = selectionSize(selection);
  const total = expected[0] * expected[1] * expected[2];
  const invalid = () => new Error('原生选区返回的数据不完整，请重新加载');
  if (
    !bounded(data.min, 3) ||
    !bounded(data.size, 3) ||
    data.size.some((v, k) => v !== expected[k] || data.min[k] !== selection.bounds[0][k]) ||
    !Array.isArray(data.palette) ||
    data.palette.length > 8192 ||
    data.palette[0]?.id !== 'minecraft:air' ||
    data.palette.some((p) => !p || typeof p.id !== 'string') ||
    !Array.isArray(data.cells) ||
    !Array.isArray(data.holes) ||
    (!data.cells.length && !blocked.length) ||
    data.cells.length + data.holes.length + blocked.length !== total
  )
    throw invalid();
  const seen = new Uint8Array(total);
  for (const row of blocked) {
    if (
      !Array.isArray(row) ||
      row.length !== 2 ||
      !Number.isInteger(row[0]) ||
      seen[row[0]] !== 0 ||
      typeof row[1] !== 'string' ||
      !row[1] ||
      row[1].length > 512
    )
      throw invalid();
    seen[row[0]] = 5;
  }
  for (const row of data.cells) {
    if (!bounded(row, 2)) throw invalid();
    const [i, slot] = row;
    if (seen[i] !== 0 || !data.palette[slot]) throw invalid();
    seen[i] = slot === 0 ? 1 : 2;
  }
  for (const index of data.holes) {
    if (!Number.isInteger(index) || seen[index] !== 0) throw invalid();
    seen[index] = 3;
  }
  for (const [i, encoded] of data.entities ?? []) {
    if (
      !Number.isInteger(i) ||
      seen[i] !== 2 ||
      typeof encoded !== 'string' ||
      !encoded.length ||
      encoded.length > 87384
    )
      throw invalid();
    seen[i] = 4;
  }
}
