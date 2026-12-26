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
