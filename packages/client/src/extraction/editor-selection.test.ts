import { it, expect, vi } from 'vitest';
import type { AssetLibraryStore, XYZ } from '@owf/client';
import { decodeSchematic } from '../archivox';
import { pos, slot, volume, type Snapshot } from './index';
import { type ExtractionBox } from '../world-browser/extraction';
import { SmartJob, type SmartCandidate } from '../../../../apps/desktop/src/extraction/SmartJob';
import {
  boxSolids,
  emptyDraft,
  editDraft,
  maskAction,
  previewSelection,
  widen,
  readFrame,
  readContext,
  fromObservation,
  selectBounds,
  trackTarget,
  selectedWorld,
  type Frame,
  type SelectionDraft,
} from '../../../../apps/desktop/src/extraction/selection-frame';
import {
  bookmark,
  replay,
  verifyBrushSelection,
  pristineOrigin,
  recover,
  persist,
  flushSelectionJournal,
} from '../../../../apps/desktop/src/extraction/selection-journal';
const ipc = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: ipc, isTauri: () => true }));
const pane: XYZ = [-17, 65, 5],
  removed: XYZ = [-16, 65, 5],
  pin: XYZ = [-15, 65, 5];
const signal = new AbortController().signal;
function read([min, max]: ExtractionBox): Snapshot {
  const size = min.map((v, i) => max[i]! - v + 1) as XYZ;
  const cells = Array.from({ length: volume(size) }, (_, i): [number, number] => {
    const [x, y, z] = pos(i, size, min);
    return [i, Number(y === 65 && z === 5 && x >= -17 && x <= -13)];
  });
  return {
    source: {
      platform: 'java',
      dimension: 'overworld',
      version: '1.20.1',
      sourceId: 'fixture',
      displayName: '合成窗户',
      readOnly: true,
    },
    fingerprint: 'fixed',
    dataVersion: 3465,
    min,
    size,
    cells,
    holes: [],
    palette: [{ id: 'minecraft:air' }, { id: 'minecraft:glass' }],
  };
}
const bounds: ExtractionBox = [
  [-18, 64, 4],
  [-15, 67, 6],
];
function mock(src: Snapshot, draft: SelectionDraft, complete = false): Frame {
  const item: SmartCandidate = {
    kind: 'set',
    id: 'p0_0',
    manual: true,
    name: '窗户',
    incomplete: !complete,
    reasons: ['待核'],
    evidence: [],
    parent: null,
    cells: src.cells
      .filter(([, id]) => id)
      .map(([i]) => i)
      .filter((i) => !maskAction(src, draft).mask.exclude.includes(i)),
  };
  return {
    item,
    src,
    draft,
    bounds: [src.min, src.min.map((v, k) => v + src.size[k]! - 1) as XYZ],
  };
}
function playerDraft() {
  const manual = editDraft(emptyDraft(), 'visible', [pane, removed]);
  const corrected = editDraft(manual, 'single', [removed], true);
  return editDraft(corrected, 'positive', [pin]);
}
it('keeps only distant terrain edits outside selected columns, support, markers and adjacent cells', async () => {
  const src = read([
    [-20, 60, 1],
    [-4, 70, 12],
  ]);
  const a = mock(src, playerDraft(), true);
  const changed = (at: XYZ) => {
    const b = structuredClone(a);
    const index = slot(at, b.src.size, b.src.min);
    const cell = b.src.cells.find(([s]) => s === index)!;
    cell[1] = 1 - cell[1];
    return b;
  };
  const distant = changed([-5, 63, 7]);
  await expect(verifyBrushSelection(a, distant)).resolves.toBeUndefined();
  for (const at of [pane, pin, removed, [-17, 60, 5] as XYZ, [-18, 62, 4] as XYZ]) {
    await expect(verifyBrushSelection(a, changed(at))).rejects.toThrow('支撑');
  }
  const member = structuredClone(a);
  member.item.cells.pop();
  await expect(verifyBrushSelection(a, member)).rejects.toThrow('选区');
  const shared = { ...a, sharedReview: [1] };
  await expect(verifyBrushSelection(a, shared)).rejects.toThrow('选区');
  const hole = structuredClone(a);
  hole.src.holes.push(hole.src.cells.pop()![0]);
  await expect(verifyBrushSelection(a, hole)).rejects.toThrow('选区');
  const entity = structuredClone(a);
  entity.src.entities = [[1, 'payload']];
  await expect(verifyBrushSelection(a, entity)).rejects.toThrow('选区');
});
it('keeps manual edits on a wider negative-coordinate window and rejects alias slots', async () => {
  const draft = playerDraft();
  const frame = mock(read(bounds), draft);
  const result = await widen(
    frame,
    async (b) => read(b),
    undefined,
    signal,
    () => {},
    async (s, d) => mock(s, d, true),
  );
  expect(result.rounds).toBe(1);
  expect(selectedWorld(result.frame)).toContainEqual(pane);
  expect(selectedWorld(result.frame)).not.toContainEqual(removed);
  const { src } = result.frame;
  const action = maskAction(src, draft);
  expect(action.slots).toEqual([slot(pin, src.size, src.min)]);
  expect(action.mask.include).toEqual([slot(pane, src.size, src.min)]);
  expect(action.mask.exclude).toEqual([slot(removed, src.size, src.min)]);
  expect(action.mask.exclude).not.toEqual(maskAction(frame.src, draft).mask.exclude);
  expect(() => maskAction(src, { ...draft, positive: [[src.min[0] - 1, 65, 5]] })).toThrow('超出');
  expect(() =>
    selectBounds(
      [
        [0, 0, 0],
        [128, 4, 0],
      ],
      'visible',
    ),
  ).toThrow('最多');
  const change = editDraft(draft, 'shared', [pane]);
  expect(change.shared).toEqual([pane]);
  expect(editDraft(change, 'erase', [pane])).toEqual(draft);
});
it('checks overlap, target continuity, budget, cancellation and blocked box cells', async () => {
  const src = read(bounds),
    draft = playerDraft(),
    base = mock(src, draft);
  expect(boxSolids(src, bounds)).toEqual([pane, removed, pin]);
  const idx = slot(removed, src.size, src.min);
  const blocked = fromObservation(
    { ...src, blocked: [[idx, '受阻测试']], cells: src.cells.filter(([i]) => i !== idx) },
    src.source,
    'opaque',
  );
  expect(blocked.holes).toEqual([idx]);
  expect(() => boxSolids(blocked, bounds)).toThrow('受阻测试');
  expect(() => trackTarget(base, { ...base, item: { ...base.item, cells: [idx] } })).toThrow(
    '主体差异',
  );
  const changed = await widen(
    base,
    async (b) => {
      const v = read(b);
      v.palette[1] = { id: 'minecraft:stone' };
      return v;
    },
    undefined,
    signal,
    () => {},
  );
  expect(changed.frame).toBe(base);
  expect(changed.warning).toContain('不一致');
  expect(
    (
      await widen(
        base,
        async (b) => read(b),
        { min: bounds[0], max: bounds[1] },
        signal,
        () => {},
      )
    ).warning,
  ).toContain('预算');
  const stop = new AbortController();
  await expect(
    readFrame(
      async (b) => {
        stop.abort();
        return read(b);
      },
      bounds,
      stop.signal,
    ),
  ).rejects.toThrow();
});
it('replays an explicit confirmation from metadata and writes a real sparse schematic through SmartJob', async () => {
  const draft = playerDraft(),
    src = read([
      [-20, 63, 3],
      [-11, 68, 7],
    ]);
  const item = { ...mock(src, draft, true).item, reasons: [] };
  ipc.mockImplementation(async (command, payload) => {
    expect(command).toBe('inspect_observation');
    expect(payload.selection.op).toBe('mask');
    expect(payload.confirmSelection).toBe(true);
    expect(payload.input.history).toBeUndefined();
    return { candidates: [item] };
  });
  const frame = await previewSelection(src, draft, signal, true);
  const mark = await bookmark(frame, 'test');
  expect(JSON.stringify(mark)).not.toMatch(/minecraft|fingerprint|nativeProof/);
  const restored = await replay(mark, async (b) => read(b), signal);
  const storeExtracted = vi.fn(async () => ({ assetId: 'test', version: 1 }));
  const library = { storeExtracted } as unknown as AssetLibraryStore;
  const job = new SmartJob(restored.src, library);
  await job.storeReviewed(restored.item, mark.batch, 'part.' + mark.digest, signal);
  const data = (
    storeExtracted.mock.calls[0] as unknown as [string, string, { bytes: Uint8Array }]
  )[2];
  const schematic = await decodeSchematic(data.bytes);
  expect(JSON.stringify(schematic)).toContain('minecraft:structure_void');
  expect(JSON.stringify(schematic)).toContain('minecraft:glass');
  await expect(
    job.storeReviewed({ ...item, incomplete: true }, 'test', 'bad', signal),
  ).rejects.toThrow('复核');
  expect(storeExtracted).toHaveBeenCalledTimes(1);
  src.palette[1] = { id: 'minecraft:stone' };
  await expect(replay(mark, async () => src, signal)).rejects.toThrow('变化');
  await expect(
    replay(
      mark,
      async (b) => {
        const fresh = read(b);
        fresh.palette[1] = { id: 'minecraft:stone' };
        return fresh;
      },
      signal,
    ),
  ).rejects.toThrow('变化');
});

it('retries only missing context pages and never shrinks the actual picked extents', async () => {
  const first: XYZ = [-17, 65, 5],
    last: XYZ = [-13, 65, 5];
  const scope = selectBounds([first, last], 'building');
  const reader = vi.fn(async (bounds: ExtractionBox) => {
    if (bounds[0][1] < 64 || bounds[1][1] > 79) throw Error('选区存在未载入或损坏的页');
    return read(bounds);
  });
  const src = await readContext(reader, scope, [first, last], signal);
  expect(src.min[1]).toBe(64);
  expect(boxSolids(src, [first, last])).toHaveLength(5);
  expect(reader).toHaveBeenCalledTimes(2);
  await expect(readContext(reader, scope, [first, [-13, 63, 5]], signal)).rejects.toThrow('损坏');
  const refused = vi.fn(async () => {
    throw Error('来源快照已变化');
  });
  await expect(readContext(refused, scope, [first], signal)).rejects.toThrow('快照');
  expect(refused).toHaveBeenCalledOnce();
});

const records = vi.hoisted(() => new Map<string, unknown>());
vi.mock('./checkpoint', () => ({
  loadCheckpoint: async (key: string) => structuredClone(records.get(key)),
  replaceCheckpoints: async (entries: [string, unknown][]) => {
    for (const [k, v] of entries) {
      if (v === undefined) records.delete(k);
      else records.set(k, JSON.parse(JSON.stringify(v)));
    }
  },
}));

it('isolates working copies but can re-open the pristine source before the first edit', async () => {
  records.clear();
  const origin = pristineOrigin({
    selectionOrigin: 'java-digest',
    revision: 0,
    edit: { cursor: 0, pending: 0 },
  });
  expect(origin).toBe('java-digest');
  for (const [revision, cursor, pending] of [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 5],
  ] as const) {
    expect(
      pristineOrigin({ selectionOrigin: 'java-digest', revision, edit: { cursor, pending } }),
    ).toBeUndefined();
  }
  const frame = mock(read(bounds), playerDraft());
  const first = await bookmark(frame, 'unedited');
  void persist('project-A', first, origin);
  await flushSelectionJournal();
  expect(await recover('project-B', origin)).toEqual(first);
  expect(await recover('project-B', 'another-origin')).toBeUndefined();
  expect(await recover('project-B')).toBeUndefined();
  const modified = await bookmark(frame, 'personal');
  await persist('project-B', modified);
  expect(await recover('project-A')).toEqual(first);
  expect(await recover('project-B', origin)).toEqual(modified);
  expect(await recover('project-C', origin)).toEqual(first);
  await persist('project-C', undefined, origin);
  expect(await recover('project-D', origin)).toBeUndefined();
  expect(await recover('project-B')).toEqual(modified);
  expect(JSON.stringify([...records])).not.toMatch(
    /java-digest|project-A|minecraft|fingerprint|nativeProof/,
  );
});

it('rejects changed checkpoints, copied ownership and stale versions before hydrating a selection', async () => {
  records.clear();
  const mark = await bookmark(mock(read(bounds), playerDraft()), 'source');
  await persist('project', mark, 'digest');
  const [[key, record], [other]] = Array.from(records) as [
    [string, { mark: typeof mark; check: string }],
    [string, unknown],
  ];
  records.set(other, record);
  await expect(recover('new-project', 'digest')).rejects.toThrow('草稿');
  for (const diff of [
    { version: 1 },
    { confirmed: true },
    { cells: [[0, 1]] },
    { draft: emptyDraft() },
  ]) {
    records.set(key, { ...record, mark: { ...record.mark, ...diff } });
    await expect(recover('project')).rejects.toThrow('草稿');
  }
  const reader = vi.fn(async (b: ExtractionBox) => read(b));
  await expect(replay({ ...mark, version: 1 } as never, reader, signal)).rejects.toThrow('无效');
  await expect(replay({ ...mark, cells: [[0, 1]] } as never, reader, signal)).rejects.toThrow(
    '无效',
  );
  expect(reader).not.toHaveBeenCalled();
});
