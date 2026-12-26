import { expect, test } from 'vitest';
import { autoScope } from './auto-scope';
import type { BrowserView } from './desktop';
import { selectionSize, type ExtractionSelection, type ObservedWindow } from './extraction';

const view: BrowserView = { center: [0, 0], tiles: [] };
const scope: ExtractionSelection = {
  bounds: [
    [-9, 1, -3],
    [-1, 10, 3],
  ],
  subtract: [],
};
const signal = new AbortController().signal;
function read(t: ExtractionSelection): ObservedWindow {
  const size = selectionSize(t);
  const cells: [number, number][] = [];
  for (let y = 0; y < size[1]; y++)
    for (let z = 0; z < size[2]; z++)
      for (let x = 0; x < size[0]; x++) {
        cells.push([cells.length, Number(x >= 1 && y >= 2 && y <= 6 && z > 0 && z < size[2] - 1)]);
      }
  return {
    size,
    min: t.bounds[0],
    palette: [{ id: 'minecraft:air' }, { id: 'minecraft:stone' }],
    cells,
    blocked: [],
    holes: [],
  };
}
const scan = async (d: ObservedWindow) => [
  {
    kind: 'building',
    parent: null,
    cells: d.cells.filter((r) => r[1]).map((r) => r[0]),
    incomplete: true,
  },
];
test('continuous horizontal support stops after three rounds and never changes the old frame', async () => {
  const result = await autoScope({ observe: async (_, s) => read(s) }, view, scope, signal, scan);
  expect(result.rounds).toBe(3);
  expect(result.selection.bounds).toEqual([
    [-9, 1, -3],
    [15, 10, 3],
  ]);
  expect(result.reason).toContain('仍触边');
  expect(scope.bounds[1][0]).toBe(-1);
});
test('changes in the shared window stop the handoff', async () => {
  let seen = 0;
  await expect(
    autoScope(
      {
        observe: async (_, s) => {
          const data = read(s);
          if (++seen >= 2) data.cells[0]![1] = 1;
          return data;
        },
      },
      view,
      scope,
      signal,
      scan,
    ),
  ).rejects.toThrow('重叠');
});
test('a new object without common world slots cannot replace the original', async () => {
  let calls = 0;
  const r = await autoScope(
    { observe: async (_, s) => read(s) },
    view,
    scope,
    signal,
    async (d) => {
      const [item] = await scan(d);
      if (++calls > 1) item!.cells = item!.cells.filter((s) => s % d.size[0] >= 9);
      return [item!];
    },
  );
  expect(r.selection).toEqual(scope);
  expect(r.rounds).toBe(0);
});
test('the single-object limit prevents even an initial read on an oversized frame', async () => {
  let reads = 0;
  await expect(
    autoScope(
      {
        observe: async (_, s) => {
          reads++;
          return read(s);
        },
      },
      view,
      {
        ...scope,
        bounds: [
          [0, 0, 0],
          [64, 15, 63],
        ],
      },
      signal,
      scan,
    ),
  ).rejects.toThrow('65,536');
  expect(reads).toBe(0);
});

test('discards a disputed expansion, and returns only the independently rechecked original', async () => {
  let calls = 0;
  const result = await autoScope(
    {
      observe: async (_, s) => {
        calls++;
        const data = read(s);
        if (calls === 2) data.cells[0]![1] = 1;
        return data;
      },
    },
    view,
    scope,
    signal,
    scan,
  );
  expect(result.rounds).toBe(0);
  expect(result.selection).toEqual(scope);
  expect(result.reason).toContain('放弃扩框');
  expect(calls).toBe(3);
});
