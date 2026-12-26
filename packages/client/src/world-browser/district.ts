import type { XYZ } from '../voxels';
import { brushState, volume } from '../extraction';
import type { BrowserView, DesktopWorld } from './desktop';
import { intersection } from './edge-scope';
import {
  districtSize,
  selectionSize,
  validateObservation,
  type ExtractionBox,
  type ExtractionSelection,
  type ObservedWindow,
} from './extraction';
import { inspectionRequest, type Inspection, type Outline } from './preflight';

interface Tile {
  min: XYZ;
  size: XYZ;
  palette: string[];
  values: number[];
  restricted: number[];
}
type Stats = { known: number; holes: number; blocked: number; overlap: number; tiles: number };
type Item = {
  id: string;
  kind: string;
  name: string;
  parent: string | null;
  count: number;
  box: ExtractionBox;
  notes: string[];
  incomplete: boolean;
  restricted: number;
};
export type DistrictInspection = Inspection & { district: Stats };
const axes = [0, 1, 2] as const;
const overlap = 2;
const maxTiles = 64;
const maxReads = 2_000_000;

function clipped(scope: ExtractionSelection, bounds: ExtractionBox): ExtractionSelection {
  const subtract = scope.subtract
    .map((s) => intersection(s, bounds))
    .filter((s): s is ExtractionBox => !!s);
  return { ...scope, bounds, subtract };
}

// Split only X and Z. Every observation keeps the entire original height.
// Minimize source verifications, then duplicated volume. No stitched grid
// or ownership decisions are produced by the client.
export function districtTiles(scope: ExtractionSelection): ExtractionSelection[] {
  const [w, h, d] = districtSize(scope);
  const largest = (span: number, n: number) => Math.ceil((span - overlap) / n) + overlap;
  let best: { nx: number; nz: number; reads: number } | undefined;
  for (let nx = 1; nx <= Math.min(maxTiles, Math.max(1, w - overlap)); nx++) {
    const sx = largest(w, nx);
    if (sx > 128) continue;
    for (let nz = 1; nx * nz <= maxTiles && nz <= Math.max(1, d - overlap); nz++) {
      const sz = largest(d, nz);
      if (sz > 128 || sx * h * sz > 65536) continue;
      const reads = (w + overlap * (nx - 1)) * h * (d + overlap * (nz - 1));
      if (
        reads <= maxReads &&
        (!best ||
          nx * nz < best.nx * best.nz ||
          (nx * nz === best.nx * best.nz && reads < best.reads))
      )
        best = { nx, nz, reads };
    }
  }
  if (!best) throw Error('街区需要过多分片，请缩小分析范围。');
  const { nx, nz } = best;
  const [a, b] = scope.bounds;
  const x = (i: number) => a[0] + Math.floor(((w - overlap) * i) / nx);
  const z = (i: number) => a[2] + Math.floor(((d - overlap) * i) / nz);
  const parts: ExtractionSelection[] = [];
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const part = clipped(scope, [
        [x(i), a[1], z(j)],
        [x(i + 1) + overlap - 1, b[1], z(j + 1) + overlap - 1],
      ]);
      selectionSize(part);
      parts.push(part);
    }
  return parts;
}

// Only user exclusions may be emitted without a source observation. The
// ordinary selection endpoint correctly rejects a completely empty selection.
function exclusions(part: ExtractionSelection, size: XYZ) {
  const excluded = new Uint8Array(volume(size));
  const [w, , d] = size;
  const [ox, oy, oz] = part.bounds[0];
  for (const [a, b] of part.subtract) {
    for (let y = a[1]; y <= b[1]; y++)
      for (let z = a[2]; z <= b[2]; z++) {
        const start = w * (z - oz + d * (y - oy)) - ox;
        excluded.fill(1, start + a[0], start + b[0] + 1);
      }
  }
  return excluded;
}

function encode(part: ExtractionSelection, data: ObservedWindow, excluded: Uint8Array): Tile {
  validateObservation(data, part);
  if (
    data.holes.some((i) => !excluded[i]) ||
    data.holes.length !== excluded.reduce((a, b) => a + b, 0)
  )
    throw Error('扣除位置与原选区不一致，请重新检查。');
  const values = Array<number>(excluded.length).fill(-1);
  for (const [slot, id] of data.cells) values[slot] = id;
  for (const [slot] of data.blocked) values[slot] = -2;
  return {
    min: data.min,
    size: data.size,
    palette: data.palette.map(brushState),
    values,
    restricted: (data.restricted ?? []).map(([slot]) => slot),
  };
}

const count = (value: number) => Number.isSafeInteger(value) && value >= 0;
function describe(scope: ExtractionSelection, item: Item): Outline {
  const [from, to] = scope.bounds;
  const { box, name, count: n, notes, incomplete, restricted } = item;
  if (
    !Array.isArray(box) ||
    box.length !== 2 ||
    !box.every((p) => Array.isArray(p) && p.length === 3) ||
    !axes.every(
      (k) =>
        Number.isInteger(box[0][k]) &&
        Number.isInteger(box[1][k]) &&
        box[0][k] >= from[k] &&
        box[0][k] <= box[1][k] &&
        box[1][k] <= to[k],
    ) ||
    !count(n) ||
    !n ||
    n > volume(districtSize({ bounds: box, subtract: [] })) ||
    !count(restricted) ||
    restricted > n ||
    typeof incomplete !== 'boolean' ||
    typeof name !== 'string' ||
    typeof item.kind !== 'string' ||
    typeof item.id !== 'string' ||
    (item.parent !== null && typeof item.parent !== 'string') ||
    !Array.isArray(notes) ||
    !notes.every((v) => typeof v === 'string')
  )
    throw Error('街区候选超出所选范围或数据不完整，请重新分析。');
  const row: Outline = { box, name, count: n, incomplete, label: '框回此栋', restricted, notes };
  if (item.parent !== null) row.reason = '子项需要保留共墙和上级范围，请先选择整栋。';
  else if (item.kind !== 'building') row.reason = '这项是共享空间或其他结构，请从对应建筑复核。';
  else if (incomplete) row.reason = '候选不完整，请扩大街区边界或检查扣除范围，再重新分析。';
  else {
    for (const pad of [2, 1]) {
      const min = axes.map((k) => Math.max(from[k], box[0][k] - pad)) as XYZ;
      const max = axes.map((k) => Math.min(to[k], box[1][k] + pad)) as XYZ;
      const selection = clipped(scope, [min, max]);
      try {
        selectionSize(selection);
      } catch {
        continue;
      }
      row.adjustment = selection;
      break;
    }
    if (!row.adjustment) row.reason = '候选或必要余量超过单件预算，请分层或分片复核。';
  }
  return row;
}

export async function inspectDistrict(
  reader: Pick<DesktopWorld, 'observe'>,
  view: BrowserView,
  scope: ExtractionSelection,
  signal: AbortSignal,
  progress: (text: string) => void,
): Promise<DistrictInspection> {
  signal.throwIfAborted();
  const parts = districtTiles(scope);
  const tiles: Tile[] = [];
  const total = volume(districtSize(scope));
  let reads = 0;
  let any = false;
  for (const part of parts) {
    progress(`街区分析 · 核对分片 ${tiles.length + 1} / ${parts.length}…`);
    signal.throwIfAborted();
    const size = selectionSize(part);
    const excluded = exclusions(part, size);
    reads += excluded.length;
    if (excluded.every(Boolean)) {
      tiles.push({
        min: part.bounds[0],
        size,
        palette: ['minecraft:air'],
        values: Array(excluded.length).fill(-1),
        restricted: [],
      });
      continue;
    }
    any = true;
    try {
      const data = await reader.observe(view, part, signal);
      signal.throwIfAborted();
      tiles.push(encode(part, data, excluded));
    } catch (error) {
      signal.throwIfAborted();
      const reason = error instanceof Error ? error.message : String(error);
      throw Error(`街区分片 ${tiles.length + 1} / ${parts.length} 未通过核对。${reason}`);
    }
  }
  if (!any) throw Error('扣除后街区为空，请调整范围。');
  progress(`街区分析 · 正在核对 ${tiles.length} 个分片并识别建筑…`);
  const reply = await inspectionRequest<Stats & { items: Item[] }>(
    'inspect_district',
    { bounds: scope.bounds, tiles },
    signal,
  );
  signal.throwIfAborted();
  const { items, known, holes, blocked, overlap, tiles: n } = reply;
  if (
    !Array.isArray(items) ||
    ![known, holes, blocked].every(count) ||
    known + holes + blocked !== total ||
    n !== tiles.length ||
    overlap !== reads - total
  )
    throw Error('街区统计与原范围不一致，请重新分析。');
  const rows = items.map((item) => describe(scope, item));
  rows.sort((a, b) => Number(!a.adjustment) - Number(!b.adjustment));
  return {
    items: rows,
    total: rows.length,
    blocked: [],
    district: { known, holes, blocked, overlap, tiles: n },
    note: !rows.length ? '未找到候选，请检查选区高度或扩大四周范围。' : undefined,
  };
}
