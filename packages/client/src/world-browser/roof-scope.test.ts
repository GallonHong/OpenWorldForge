import { expect, test, vi } from 'vitest';
import { suggestRoof } from './roof-scope';
import type { BrowserTile } from './desktop';
import { describeObservation, inspectColumns } from './preflight';
import {
  validateExtraction,
  validateObservation,
  type ExtractionSelection,
  type ObservedWindow,
} from './extraction';
const ipc = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: ipc }));
const live = new AbortController().signal;
type Shape = (x: number, z: number) => boolean;
function reader(shape: Shape, id = 'minecraft:oak_planks') {
  const seen: number[][] = [];
  return {
    seen,
    async scanWindow(x: number, z: number) {
      seen.push([x, z]);
      return Array.from({ length: 9 }, (_, i): BrowserTile => {
        const chunkX = Math.floor(x / 16) + (i % 3) - 1,
          chunkZ = Math.floor(z / 16) + Math.floor(i / 3) - 1;
        const flags = Array.from({ length: 256 }, (_, n) =>
          shape(chunkX * 16 + (n % 16), chunkZ * 16 + (n >> 4)),
        );
        return {
          chunkX,
          chunkZ,
          status: 'loaded',
          top: flags.map((f) => (f ? 78 : 68)),
          blocks: flags.map((f) => (f ? id : 'minecraft:grass_block')),
        };
      });
    },
  };
}
test('roof estimate crosses negative seams, leaves margins, ignores a one-cell road link', async () => {
  const scan = reader(
    (x, z) =>
      Math.abs(z) <= 4 &&
      ((x >= -7 && x <= 2) || (x >= 8 && x <= 14) || (z === 0 && x > 2 && x < 8)),
  );
  const result = await suggestRoof(scan, [-2, 0], live);
  expect(result.selection.bounds).toEqual([
    [-9, 60, -6],
    [4, 80, 6],
  ]);
  expect(result.roofColumns).toBe(90);
  expect(scan.seen).toHaveLength(1);
});
test('a larger footprint reads a bounded second ring and never clips to the first window', async () => {
  const scan = reader((x, z) => x >= -28 && x <= 18 && Math.abs(z) <= 8);
  const result = await suggestRoof(scan, [0, 1], live);
  expect(result.selection.bounds).toEqual([
    [-30, 60, -10],
    [20, 80, 10],
  ]);
  expect(result.addedWindows).toBe(9);
  expect(new Set(scan.seen.map((p) => p.join(','))).size).toBe(9);
});
test('roof probe refuses large connected tracts, foliage, flat terrain and cancelled requests', async () => {
  const scan = reader(() => true);
  await expect(suggestRoof(scan, [5, 5], live)).rejects.toThrow(/未找到/);
  expect(scan.seen.length).toBe(9);
  await expect(
    suggestRoof(
      reader((x, z) => Math.abs(x) + Math.abs(z) < 10, 'minecraft:oak_leaves'),
      [0, 0],
      live,
    ),
  ).rejects.toThrow(/屋面/);
  await expect(
    suggestRoof(
      reader(() => false),
      [0, 0],
      live,
    ),
  ).rejects.toThrow(/屋面/);
  await expect(
    suggestRoof(
      reader((x, z) => Math.max(Math.abs(x), Math.abs(z)) <= 28),
      [0, 0],
      live,
    ),
  ).rejects.toThrow(/超过单框/);
  const c = new AbortController();
  c.abort();
  await expect(suggestRoof(scan, [5, 5], c.signal)).rejects.toThrow();
  expect(scan.seen.length).toBe(9);
});
const data: ObservedWindow = {
  min: [0, 50, 0],
  size: [7, 1, 1],
  cells: [
    [0, 0],
    [1, 0],
    [2, 1],
    [3, 1],
    [4, 0],
  ],
  palette: [
    { id: 'minecraft:air', properties: {} },
    { id: 'minecraft:stone', properties: {} },
  ],
  holes: [6],
  blocked: [[5, '不能迁移']],
};
const scope: ExtractionSelection = {
  bounds: [
    [0, 50, 0],
    [6, 50, 0],
  ],
  subtract: [
    [
      [6, 50, 0],
      [6, 50, 0],
    ],
  ],
};
const row = { name: '甲', cells: [2, 3], incomplete: false, reasons: [], parent: null };
test('a diagnostic is never a transfer. It separates blocked cells from air and exclusions', () => {
  validateObservation(data, scope);
  expect(() => validateExtraction(data, scope)).toThrow('只读观察');
  for (const bad of [0, 3, 6, 7, -1])
    expect(() => validateObservation({ ...data, blocked: [[bad, '冲突']] }, scope)).toThrow();
  expect(() => describeObservation(data, scope, [{ ...row, cells: [3, 5] }])).toThrow('受阻');
  const result = describeObservation(data, scope, [row]);
  expect(result.blocked[0]?.at).toEqual([5, 50, 0]);
  expect(result.items[0]?.adjustment?.bounds).toEqual([
    [0, 50, 0],
    [4, 50, 0],
  ]);
  expect(
    describeObservation(data, scope, [{ ...row, parent: 'other' }]).items[0]?.adjustment,
  ).toBeUndefined();
});
test('edge growth preserves the entire original depth and existing exclusions, even on negative seams', () => {
  const src: ExtractionSelection = {
    bounds: [
      [-20, 20, -10],
      [0, 60, 10],
    ],
    subtract: [
      [
        [-20, 21, -10],
        [-18, 23, -9],
      ],
    ],
  };
  const indices = [20 + 21 * (10 + 21 * 15), 19 + 21 * (10 + 21 * 20)];
  const d: ObservedWindow = {
    ...data,
    min: src.bounds[0],
    size: [21, 41, 21],
    blocked: [],
    cells: indices.map((i) => [i, 1]),
  };
  const r = describeObservation(d, src, [{ ...row, cells: indices, incomplete: true }]).items[0]!;
  expect(r.adjustment).toEqual({
    ...src,
    bounds: [
      [-20, 20, -10],
      [2, 60, 10],
    ],
  });
  expect(r.label).toContain('东');
});
test('abort tells the detached review to stop and drops its reply', async () => {
  const abort = new AbortController();
  let finish!: (v: unknown) => void;
  ipc
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(undefined);
  const checking = inspectColumns(data, scope, abort.signal);
  const [cmd, payload] = ipc.mock.calls[0]!;
  expect(cmd).toBe('inspect_observation');
  expect(payload.input.cells).toEqual(data.cells);
  abort.abort();
  expect(ipc).toHaveBeenLastCalledWith('cancel_observation', { generation: payload.generation });
  finish({ candidates: [row] });
  await expect(checking).rejects.toThrow();
});
