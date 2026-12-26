import { expect, it } from 'vitest';
import { dispatcher } from '../../../../apps/desktop/src/extraction/smart-mcp';
import type { SmartJob, SmartCandidate } from '../../../../apps/desktop/src/extraction/SmartJob';

it('reports full-tree leaves across pages and counts each shared sibling slot once', async () => {
  const make = (id: string, parent: string | null, cells: number[]): SmartCandidate => ({
    id,
    parent,
    name: id,
    kind: parent ? 'unit' : 'building',
    cells,
    reasons: [],
    evidence: [],
    manual: false,
    incomplete: false,
  });
  const candidates = [
    make('building', null, [1, 2, 3, 4, 5, 6]),
    make('merged', 'building', [1, 2, 3, 4, 5]),
    make('outside', 'building', [5, 6]),
    make('a', 'merged', [1, 2, 3]),
    make('b', 'merged', [2, 3, 4]),
    make('c', 'merged', [3, 4, 5]),
  ];
  const job = {
    src: { min: [0, 0, 0], size: [8, 1, 1] },
    getSnapshot: () => ({ candidates, revision: 3, batchId: 'trial', saved: ['outside'] }),
    candidate: (id: string) => candidates.find((c) => c.id === id),
    group: (item: SmartCandidate) => item.cells.map((s) => ({ at: [s, 1, 0] })),
  } as unknown as SmartJob;
  const call = dispatcher(job),
    signal = new AbortController().signal;
  expect(await call('list_candidates', { offset: 1, limit: 2 }, signal)).toMatchObject({
    total: 6,
    leafTotal: 4,
    nextOffset: 3,
    candidates: [
      { id: 'merged', leaf: false, count: 5 },
      { id: 'outside', leaf: true, saved: true },
    ],
  });
  expect(await call('inspect_candidate', { candidateId: 'a' }, signal)).toMatchObject({
    leaf: true,
    count: 3,
    sharedCount: 2,
    sharedWith: [
      { id: 'b', count: 2 },
      { id: 'c', count: 1 },
    ],
  });
  expect(await call('inspect_candidate', { candidateId: 'building' }, signal)).toMatchObject({
    leaf: false,
    sharedCount: 0,
    sharedWith: [],
  });
});

it('round trips three mask roles with repeated XZ and rejects stale and outside points', async () => {
  const item: SmartCandidate = {
    id: 'p3_0',
    name: 'demo',
    parent: null,
    kind: 'building',
    manual: false,
    incomplete: false,
    cells: [0, 6, 5],
    reasons: ['待核'],
    evidence: [],
    guidance: { positive: [0, 6], negative: [3], shared: [5] },
  };
  const src = { size: [3, 2, 2], min: [-2, 6, -5] };
  let calls = 0;
  const job = {
    src,
    getSnapshot: () => ({ revision: 3, batchId: 'trial', saved: [], candidates: [] }),
    replay: (_id: string, _args: unknown, run: () => unknown) => run(),
    edit: async (action: unknown) => {
      calls++;
      expect(action).toEqual({
        op: 'guide',
        ids: [],
        slots: [0, 6],
        negative: [3],
        shared: [5],
        automatic: true,
      });
      return { revision: 4, candidates: [item] };
    },
    candidate: () => item,
    group: () => [{ at: [-2, 6, -5] }, { at: [-2, 7, -5] }],
  } as unknown as SmartJob;
  const run = dispatcher(job),
    signal = new AbortController().signal;
  const pins: Record<'positive' | 'negative' | 'shared', [number, number, number][]> = {
    positive: [
      [-2, 6, -5],
      [-2, 7, -5],
    ],
    negative: [[-2, 6, -4]],
    shared: [[0, 6, -4]],
  };
  const input = { ...pins, batchId: 'trial', revision: 3, opId: 'signed' };
  await expect(run('guide_mask', { ...input, revision: 2 }, signal)).rejects.toThrow('已变化');
  await expect(run('guide_mask', { ...input, shared: [[1, 7, -5]] }, signal)).rejects.toThrow(
    '超出',
  );
  expect(await run('guide_mask', input, signal)).toMatchObject({
    mask: { id: 'p3_0', ready: false, mask: { positive: 2, negative: 1, shared: 1 } },
  });
  expect(await run('inspect_candidate', { candidateId: 'p3_0' }, signal)).toMatchObject({
    guidance: pins,
  });
  expect(calls).toBe(1);
});
it('counts overlap between verified building roots, excluding pending windows, masks and interior items', async () => {
  const root = (id: string, cells: number[]): SmartCandidate => ({
    id,
    cells,
    parent: null,
    kind: 'building',
    name: id,
    reasons: [],
    evidence: [],
    manual: false,
    incomplete: false,
  });
  const candidates: SmartCandidate[] = [
    root('a', [0, 1, 2, 3]),
    root('b', [2, 3, 4]),
    root('c', [3, 5]),
    { ...root('rough', [0, 1, 2, 3]), reasons: ['待核'] },
    { ...root('cut', [0, 1]), incomplete: true },
    { ...root('mask', [0, 1]), guidance: { positive: [0], negative: [], shared: [] } },
    { ...root('object', [0, 1]), kind: 'object' },
    { ...root('unit', [0, 1]), kind: 'unit', parent: 'a' },
  ];
  const job = {
    src: { min: [0, 0, 0], size: [8, 1, 1] },
    getSnapshot: () => ({ revision: 2, batchId: 'test', candidates, saved: [] }),
    candidate: (id: string) => candidates.find((c) => c.id === id),
    group: (item: SmartCandidate) => item.cells.map((i) => ({ at: [i, 0, 0] })),
  } as unknown as SmartJob;
  const get = (candidateId: string) =>
    dispatcher(job)('inspect_candidate', { candidateId }, new AbortController().signal);
  expect(await get('a')).toMatchObject({
    sharedCount: 2,
    sharedWith: [
      { id: 'b', count: 2 },
      { id: 'c', count: 1 },
    ],
  });
  for (const id of ['rough', 'cut', 'mask', 'object', 'unit'])
    expect(await get(id)).toMatchObject({ sharedCount: 0, sharedWith: [] });
});
