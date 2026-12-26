import type { XYZ } from '../voxels';
import type { BrowserView, DesktopWorld } from './desktop';
import {
  selectionSize,
  validateObservation,
  type ExtractionBox,
  type ExtractionSelection,
  type ObservedWindow,
} from './extraction';

const axes = [0, 1, 2] as const;
const tooLarge = '连续范围超过单框预算或补读上限，请分片复核。原框未变。';
const noBoundary = '未找到连续的已知空带，请分片复核或手动调整。原框未变。';
const overlap = '补读范围与先前观察的重叠方块不一致，请重新预检。';

export function intersection(a: ExtractionBox, b: ExtractionBox): ExtractionBox | undefined {
  const lo = axes.map((i) => Math.max(a[0][i], b[0][i])) as XYZ;
  const hi = axes.map((i) => Math.min(a[1][i], b[1][i])) as XYZ;
  if (axes.every((i) => lo[i] <= hi[i])) return [lo, hi];
}

// Compare world coordinates and actual states, never window-local palette
// indices. Entity payloads stay out of this geometry-only consistency check.
export function snapshot(data: ObservedWindow, scope: ExtractionSelection) {
  validateObservation(data, scope);
  const [w, h, d] = data.size;
  const [x, y, z] = data.min;
  const tags = data.palette.map((p, i) =>
    i === 0 ? 'air' : JSON.stringify([p.id, Object.entries(p.properties ?? {}).sort()]),
  );
  const slots = Array<string>(w * h * d).fill('excluded');
  for (const [i, id] of data.cells) slots[i] = tags[id]!;
  for (const [i, reason] of data.blocked) slots[i] = 'blocked:' + reason;
  for (const [i, reason] of data.restricted ?? []) slots[i] += ':' + reason;
  return {
    bounds: scope.bounds,
    at: (u: number, v: number, t: number) => slots[u - x + w * (t - z + d * (v - y))],
  };
}

export function matches(a: ReturnType<typeof snapshot>, b: ReturnType<typeof snapshot>) {
  const common = intersection(a.bounds, b.bounds);
  if (!common) return;
  const [lo, hi] = common;
  for (let y = lo[1]; y <= hi[1]; y++)
    for (let z = lo[2]; z <= hi[2]; z++)
      for (let x = lo[0]; x <= hi[0]; x++)
        if (a.at(x, y, z) !== b.at(x, y, z)) throw Error(overlap);
}

type Axis = 0 | 1 | 2;
const crossAxes = [
  [1, 2],
  [0, 2],
  [0, 1],
] as const;
function clearPlane(
  sample: ReturnType<typeof snapshot>,
  [lo, hi]: ExtractionBox,
  axis: Axis,
  position: number,
) {
  const [u, v] = crossAxes[axis];
  const point: XYZ = [...lo];
  point[axis] = position;
  for (let i = lo[u]; i <= hi[u]; i++)
    for (let j = lo[v]; j <= hi[v]; j++) {
      point[u] = i;
      point[v] = j;
      if (sample.at(...point) !== 'air') return false;
    }
  return true;
}

// Probe only the faces the original candidate touched. Adjacent slabs share
// one complete plane. No voxel is added to the candidate by this operation.
export async function extendEdges(
  reader: Pick<DesktopWorld, 'observe'>,
  view: BrowserView,
  scope: ExtractionSelection,
  box: ExtractionBox,
  original: ObservedWindow,
  signal: AbortSignal,
): Promise<ExtractionSelection> {
  signal.throwIfAborted();
  const checked = [snapshot(original, scope)];
  let budget = 4 * 65536;
  const bounds: ExtractionBox = [[...scope.bounds[0]], [...scope.bounds[1]]];
  const faces: { axis: Axis; side: 0 | 1 }[] = [];
  for (const axis of [1, 0, 2] as const)
    for (const side of [0, 1] as const)
      if (box[side][axis] === scope.bounds[side][axis]) faces.push({ axis, side });
  if (!faces.length) throw Error(noBoundary);
  function projection(axis: Axis): ExtractionBox {
    const lo: XYZ = [...box[0]],
      hi: XYZ = [...box[1]];
    for (const a of crossAxes[axis]) {
      if (bounds[0][a] < scope.bounds[0][a]) lo[a] = bounds[0][a];
      if (bounds[1][a] > scope.bounds[1][a]) hi[a] = bounds[1][a];
    }
    if (axis !== 1 && hi[1] - lo[1] >= 3) lo[1]++;
    return [lo, hi];
  }
  async function read(selection: ExtractionSelection) {
    signal.throwIfAborted();
    const [w, h, d] = selectionSize(selection);
    budget -= w * h * d;
    if (budget < 0 || checked.length > 12) throw Error(tooLarge);
    const data = await reader.observe(view, selection, signal);
    signal.throwIfAborted();
    const sample = snapshot(data, selection);
    for (const older of checked) matches(sample, older);
    checked.push(sample);
    return { sample, data };
  }
  // Leave two verified planes beyond the last obstruction. When searching
  // sideways the lowest layer can be the continuous street or floor.
  for (const { axis, side } of faces) {
    const delta = side ? 1 : -1;
    const [u, v] = crossAxes[axis];
    const [lo, hi] = projection(axis);
    const area = (hi[u] - lo[u] + 1) * (hi[v] - lo[v] + 1);
    const maxStride = Math.min(16, Math.floor(65536 / area) - 1);
    if (maxStride < 1) throw Error(tooLarge);
    let cursor = scope.bounds[side][axis],
      empty = 0;
    while (empty < 2) {
      // Avoid pulling an unrelated, possibly ungenerated chunk beyond
      // a sufficient margin still contained in the current section.
      const offset = cursor & 15;
      const stride = Math.min(maxStride, (side ? 15 - offset : offset) || 16);
      const slab: ExtractionBox = [[...lo], [...hi]];
      slab[side][axis] = cursor + delta * stride;
      slab[side ? 0 : 1][axis] = cursor;
      const subtract = scope.subtract
        .map((b) => intersection(b, slab))
        .filter((b): b is ExtractionBox => !!b);
      const { sample } = await read({ ...scope, bounds: slab, subtract });
      for (let step = 1; step <= stride && empty < 2; step++) {
        cursor += delta;
        empty = clearPlane(sample, slab, axis, cursor) ? empty + 1 : 0;
      }
      bounds[side][axis] = cursor;
      try {
        selectionSize({ ...scope, bounds });
      } catch {
        throw Error(tooLarge);
      }
    }
  }
  const result = { ...scope, bounds };
  // A strip need not cover the entire enlarged box. Verify its corners,
  // original cut-outs and every prior overlap before proposing it to the UI.
  const { data, sample } = await read(result);
  if (data.blocked.length) throw Error('补读范围内有受阻方块，请检查原框或分片复核。');
  for (const { axis, side } of faces) {
    const position = bounds[side][axis],
      projected = projection(axis);
    if (
      !clearPlane(sample, projected, axis, position) ||
      !clearPlane(sample, projected, axis, position + (side ? -1 : 1))
    )
      throw Error(noBoundary);
  }
  return result;
}
