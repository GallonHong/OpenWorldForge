import { beforeEach, expect, it, vi } from 'vitest';
import { volume } from '../extraction';
import type { XYZ } from '../voxels';
import type { BrowserView } from './desktop';
import { districtTiles, inspectDistrict } from './district';
import {
  districtSize,
  selectionSize,
  type ExtractionSelection,
  type ObservedWindow,
} from './extraction';
import { inspectColumns } from './preflight';

const ipc = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: ipc }));
beforeEach(() => {
  ipc.mockReset();
});
const live = new AbortController().signal;
const view: BrowserView = { center: [-1, 23], tiles: [] };
const box = ([x, y, z]: XYZ): ExtractionSelection => ({
  bounds: [
    [-513, -8, 511],
    [-514 + x, y - 9, 510 + z],
  ],
  subtract: [],
});

it.each([
  [96, 48, 48],
  [32, 128, 32],
  [44, 512, 44],
  [256, 512, 1],
  [1, 512, 256],
  [256, 15, 256],
  [100, 100, 100],
  [1, 1, 1],
  [128, 4, 128],
])('covers %i × %i × %i with overlapping full-height reads', (w, h, d) => {
  const scope = box([w, h, d]);
  const parts = districtTiles(scope);
  if (w === 96) expect(parts.length).toBe(4);
  if (h === 128) expect(parts.length).toBe(3);
  expect(parts.length).toBeLessThanOrEqual(64);
  const seen = new Uint8Array(w * d);
  const ranges = [new Map<number, number>(), new Map<number, number>()];
  let reads = 0;
  for (const part of parts) {
    const size = selectionSize(part);
    expect(size[1]).toBe(h);
    reads += volume(size);
    const [a, b] = part.bounds;
    ranges[0]!.set(a[0], b[0]);
    ranges[1]!.set(a[2], b[2]);
    for (let z = a[2]; z <= b[2]; z++)
      for (let x = a[0]; x <= b[0]; x++) seen[x + 513 + (z - 511) * w] = 1;
  }
  expect(seen.every(Boolean)).toBe(true);
  expect(reads).toBeLessThanOrEqual(2_000_000);
  for (const range of ranges) {
    const ordered = [...range].sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < ordered.length; i++)
      expect(ordered[i - 1]![1] - ordered[i]![0] + 1).toBe(2);
  }
});
it('keeps the large read budget out of individual extractions', () => {
  expect(districtSize(box([96, 48, 48]))).toEqual([96, 48, 48]);
  expect(() => selectionSize(box([96, 48, 48]))).toThrow(/65,536/);
  for (const size of [
    [101, 100, 100],
    [257, 1, 1],
    [1, 1, 257],
    [1, 513, 1],
    [0, 1, 1],
  ] as XYZ[])
    expect(() => districtTiles(box(size))).toThrow();
});

const scope: ExtractionSelection = {
  mode: 'building',
  geometry: true,
  bounds: [
    [-80, 10, 20],
    [79, 17, 29],
  ],
  subtract: [
    [
      [-3, 12, 21],
      [0, 12, 21],
    ],
    [
      [70, 10, 22],
      [70, 10, 22],
    ],
  ],
};
function observation(s: ExtractionSelection): ObservedWindow {
  const min = s.bounds[0],
    size = selectionSize(s);
  const result: ObservedWindow = {
    min,
    size,
    mode: s.mode,
    geometry: s.geometry,
    palette: [
      { id: 'minecraft:air' },
      { id: 'minecraft:oak_stairs', properties: { facing: 'west', half: 'bottom' } },
    ],
    cells: [],
    blocked: [],
    holes: [],
    restricted: [],
  };
  for (let i = 0; i < volume(size); i++) {
    const x = min[0] + (i % size[0]),
      z = min[2] + (Math.floor(i / size[0]) % size[2]),
      y = min[1] + Math.floor(i / size[0] / size[2]);
    const p = [x, y, z];
    if (s.subtract.some(([a, b]) => p.every((v, k) => v >= a[k]! && v <= b[k]!)))
      result.holes.push(i);
    else if (x === 0 && y === 11 && z === 24) result.blocked.push([i, '不可迁移']);
    else {
      const restricted = x === -1 && y === 11 && z === 24;
      result.cells.push([i, restricted ? 1 : 0]);
      if (restricted) result.restricted!.push([i, '仅几何']);
    }
  }
  return result;
}
const item = {
  id: 'd0',
  name: '甲',
  parent: null,
  kind: 'building',
  box: [
    [-1, 11, 22],
    [7, 13, 26],
  ],
  count: 1,
  restricted: 1,
  incomplete: false,
  notes: [],
};
const reply = { known: 12794, holes: 5, blocked: 1, overlap: 160, tiles: 2, items: [item] };
const inspect = (s = scope, signal = live, onRead?: (d: ObservedWindow) => void) => {
  const observe = vi.fn(async (v: BrowserView, t: ExtractionSelection) => {
    expect(v).toBe(view);
    const data = observation(t);
    onRead?.(data);
    return data;
  });
  const progress = vi.fn();
  const result = inspectDistrict({ observe }, view, s, signal, progress);
  return { result, observe, progress };
};

it('sends only signed X-fast slots, typed states and restrictions and returns a bounded re-check recipe', async () => {
  const before = structuredClone(scope);
  ipc.mockResolvedValueOnce(reply);
  const { result, observe, progress } = inspect();
  const report = await result;
  expect(progress).toHaveBeenCalledTimes(3);
  expect(observe).toHaveBeenCalledTimes(2);
  expect(ipc).toHaveBeenCalledTimes(1);
  const [command, request] = ipc.mock.calls[0]!;
  expect(command).toBe('inspect_district');
  expect(Object.keys(request).sort()).toEqual(['bounds', 'generation', 'tiles']);
  expect(request.bounds).toEqual(scope.bounds);
  for (const tile of request.tiles) {
    expect(Object.keys(tile).sort()).toEqual(['min', 'palette', 'restricted', 'size', 'values']);
    expect(tile.palette[1]).toBe('minecraft:oak_stairs[facing=west,half=bottom]');
    const i = -1 - tile.min[0] + 81 * (4 + 10);
    expect(tile.values[i]).toBe(1);
    expect(tile.values[i + 1]).toBe(-2);
    expect(tile.values[i + 81 * 7]).toBe(-1);
    expect(tile.values[0]).toBe(0);
    expect(tile.restricted).toEqual([i]);
  }
  expect(report.items[0]!.adjustment).toEqual({
    ...scope,
    bounds: [
      [-3, 10, 20],
      [9, 15, 28],
    ],
    subtract: [scope.subtract[0]],
  });
  expect(report.items[0]!.restricted).toBe(1);
  expect(scope).toEqual(before);
});

it('a completely excluded tile stays excluded without reading a superseding selection', async () => {
  const first = districtTiles(scope)[0]!.bounds;
  ipc.mockResolvedValueOnce({ ...reply, holes: 6480, known: 6320, blocked: 0, items: [] });
  const { observe, result } = inspect({ ...scope, subtract: [first] });
  await result;
  expect(observe).toHaveBeenCalledTimes(1);
  const tile = ipc.mock.calls[0]![1].tiles[0];
  expect(tile.values.every((v: number) => v === -1)).toBe(true);
  expect(tile.palette).toEqual(['minecraft:air']);
  expect(tile.restricted).toEqual([]);
  await expect(inspect({ ...scope, subtract: [scope.bounds] }).result).rejects.toThrow(/为空/);
  expect(ipc).toHaveBeenCalledTimes(1);
});
it('withholds oversized, clipped and child adjustments', async () => {
  ipc.mockResolvedValueOnce({
    ...reply,
    items: [
      { ...item, incomplete: true },
      { ...item, parent: 'd2' },
      { ...item, box: scope.bounds },
    ],
  });
  const report = await inspect().result;
  expect(report.items.every((c) => !c.adjustment)).toBe(true);
  expect(report.items.map((c) => c.reason).join(' ')).toMatch(/不完整.*上级.*预算/);
});
it('missing data, changed exclusions and restricted air cannot reach the solver', async () => {
  await expect(
    inspect(scope, live, (d) => {
      d.cells.pop();
    }).result,
  ).rejects.toThrow(/不完整/);
  await expect(
    inspect(scope, live, (d) => {
      d.restricted = [[0, '受限']];
    }).result,
  ).rejects.toThrow(/实体/);
  await expect(
    inspect(scope, live, (d) => {
      d.cells[0]![0] = d.holes[0]!;
      d.holes[0] = 0;
    }).result,
  ).rejects.toThrow(/扣除位置/);
  expect(ipc).not.toHaveBeenCalled();
});
it('rejects returned coordinates outside authorization and impossible counts', async () => {
  ipc.mockResolvedValueOnce({
    ...reply,
    items: [
      {
        ...item,
        box: [
          [-81, 11, 22],
          [1, 12, 26],
        ],
      },
    ],
  });
  await expect(inspect().result).rejects.toThrow(/超出/);
  ipc.mockResolvedValueOnce({ ...reply, known: 12795 });
  await expect(inspect().result).rejects.toThrow(/统计/);
});

it('keeps the entire body and reduces only the margin when two cells would exceed the single-item limit', async () => {
  ipc.mockResolvedValueOnce({
    ...reply,
    items: [
      {
        ...item,
        box: [
          [-62, 10, 20],
          [62, 17, 29],
        ],
      },
    ],
  });
  const report = await inspect().result;
  expect(report.items[0]!.adjustment?.bounds).toEqual([
    [-63, 10, 20],
    [63, 17, 29],
  ]);
});
it('does not publish partial candidates if a later tile fails source verification', async () => {
  let n = 0;
  const { result } = inspect(scope, live, () => {
    if (++n === 2) throw Error('来源快照已变化');
  });
  await expect(result).rejects.toThrow(/2 \/ 2.*来源快照/);
  expect(ipc).not.toHaveBeenCalled();
});
it('drops cancelled reads and shares the native inspection generation with normal preflight', async () => {
  const aborted = new AbortController();
  const partial = inspect(scope, aborted.signal, () => aborted.abort());
  await expect(partial.result).rejects.toThrow();
  expect(partial.observe).toHaveBeenCalledTimes(1);
  expect(ipc).not.toHaveBeenCalled();
  const abort = new AbortController();
  ipc.mockResolvedValueOnce({ candidates: [] });
  const part = districtTiles(scope)[0]!;
  await inspectColumns(observation(part), part, live);
  ipc
    .mockImplementationOnce(async () => {
      abort.abort();
      return reply;
    })
    .mockResolvedValueOnce(undefined);
  await expect(inspect(scope, abort.signal).result).rejects.toThrow();
  const generation = ipc.mock.calls[1]![1].generation;
  expect(generation).toBeGreaterThan(ipc.mock.calls[0]![1].generation);
  expect(ipc).toHaveBeenLastCalledWith('cancel_observation', { generation });
});
