import type { Brush, XYZ } from '../voxels';
import type { WorldSourceDescriptor } from './types';

export type ExtractionBox = [XYZ, XYZ];
export const extractionModes = { lossless: '无损', building: '建筑', training: '训练' } as const;
export type ExtractionMode = keyof typeof extractionModes;
export type EntityNotes = [number, string][];
export interface ExtractionSelection {
  /** Explicit geometry selection. Omit both for legacy strict requests. */
  mode?: ExtractionMode;
  geometry?: boolean;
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
  /** Relative slot and base64-encoded native entity NBT. Never send payloads to recognition. */
  entities?: EntityNotes;
  mode?: ExtractionMode;
  geometry?: boolean;
  /** Known solids usable for segmentation but forbidden in a structure. */
  restricted?: EntityNotes;
  /** Cells explicitly simplified by the selected mode, possibly with retained visual data. */
  stripped?: EntityNotes;
  entityTypes?: EntityNotes;
  entityVersions?: [number, number][];
  /** Native-validated Java chest pairs, in original window slots. */
  entityPairs?: [number, number][];
  /** Process-local evidence for a native Bedrock copy. Never checkpoint or expose via MCP. */
  nativeProof?: number;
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

function checkedSize({ bounds, subtract, mode, geometry }: ExtractionSelection): XYZ {
  if (
    (mode !== undefined && (!Object.hasOwn(extractionModes, mode) || typeof mode !== 'string')) ||
    (geometry !== undefined && typeof geometry !== 'boolean') ||
    (geometry && !mode) ||
    (mode && mode !== 'lossless' && !geometry)
  )
    throw Error('提取模式无效，请重新选择');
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
  if ([a[0], a[2], b[0], b[2]].some((v) => Math.abs(v) > 30_000_000))
    throw new Error('选区超出世界坐标范围');
  return size;
}

export function selectionSize(selection: ExtractionSelection): XYZ {
  const size = checkedSize(selection);
  if (size[1] > 512 || size[0] * size[1] * size[2] > 65536 || size[0] > 128 || size[2] > 128)
    throw new Error('选区最多 65,536 格，水平各轴最多 128 格，高度最多 512 格');
  return size;
}

/** Read-only context. Never substitute this for the individual extraction budget. */
export function districtSize(selection: ExtractionSelection): XYZ {
  const size = checkedSize(selection);
  if (size[1] > 512 || size[0] * size[1] * size[2] > 1_000_000 || size[0] > 256 || size[2] > 256)
    throw new Error('街区分析最多 1,000,000 格，水平各轴最多 256 格，高度最多 512 格');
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
  if (
    (selection.mode && data.mode !== selection.mode) ||
    (data.mode ?? 'lossless') !== (selection.mode ?? 'lossless') ||
    (!selection.geometry && (data.restricted?.length || data.nativeProof !== undefined)) ||
    (data.geometry !== undefined && data.geometry !== selection.geometry)
  )
    throw Error('提取模式与返回数据不匹配，请重新核对选区');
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
  validateEntityNotes(data, (i) => seen[i] === 2 || seen[i] === 4);
}

/** Check slot provenance without reimplementing the native NBT policy. */
export function validateEntityNotes(
  data: Pick<
    WorldExtraction,
    | 'mode'
    | 'entities'
    | 'restricted'
    | 'stripped'
    | 'entityTypes'
    | 'entityVersions'
    | 'entityPairs'
    | 'nativeProof'
  >,
  solid: (i: number) => boolean,
) {
  const invalid = () => Error('实体处理记录与选区不一致，请重新提取');
  const mode = data.mode ?? 'lossless';
  if (
    data.nativeProof !== undefined &&
    (!data.mode || !Number.isSafeInteger(data.nativeProof) || data.nativeProof < 1)
  )
    throw invalid();
  if (
    typeof mode !== 'string' ||
    !Object.hasOwn(extractionModes, mode) ||
    (mode === 'lossless' && data.stripped?.length) ||
    (mode === 'training' && data.entities?.length)
  )
    throw invalid();
  if (data.entityPairs !== undefined) {
    if (mode !== 'lossless' || !Array.isArray(data.entityPairs)) throw invalid();
    const seen = new Set<number>(),
      payloads = new Map(data.entities);
    for (const row of data.entityPairs) {
      if (
        !bounded(row, 2) ||
        row[0] >= row[1] ||
        row.some((i) => !solid(i) || !payloads.has(i) || seen.has(i))
      )
        throw invalid();
      seen.add(row[0]);
      seen.add(row[1]);
    }
  }
  if (data.entityVersions !== undefined) {
    if (!Array.isArray(data.entityVersions)) throw invalid();
    const seen = new Set<number>();
    for (const row of data.entityVersions) {
      if (!bounded(row, 2) || row[1] < 1 || !solid(row[0]) || seen.has(row[0])) throw invalid();
      seen.add(row[0]);
    }
  }
  for (const list of [data.restricted, data.stripped, data.entityTypes]) {
    if (list === undefined) continue;
    if (!Array.isArray(list)) throw invalid();
    const seen = new Set<number>();
    for (const pair of list) {
      if (
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        !Number.isInteger(pair[0]) ||
        !solid(pair[0]) ||
        seen.has(pair[0]) ||
        typeof pair[1] !== 'string' ||
        !pair[1] ||
        pair[1].length > 512
      )
        throw invalid();
      seen.add(pair[0]);
    }
  }
  if (data.mode) {
    const payloads = new Map(data.entities),
      restricted = new Map(data.restricted),
      stripped = new Map(data.stripped);
    for (const slot of restricted.keys())
      if (payloads.has(slot) || stripped.has(slot)) throw invalid();
    // A type marker alone cannot stand in for a missing entity payload.
    for (const [slot] of data.entityTypes ?? []) {
      if (!restricted.has(slot) && !stripped.has(slot) && !payloads.has(slot)) throw invalid();
    }
  }
}
