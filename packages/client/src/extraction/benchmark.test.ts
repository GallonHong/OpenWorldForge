import { expect, it, vi } from 'vitest';
import {
  ManualMask,
  ExposureHistory,
  iouChange,
  TrialClock,
  correction,
  parseReference,
  type ManualReference,
} from './benchmark';
import { SmartJob } from '../../../../apps/desktop/src/extraction/SmartJob';
import type { AssetLibraryStore } from '@owf/client';
import { recognitionSample } from './recognition-samples';

const { ipc, save } = vi.hoisted(() => ({ ipc: vi.fn(), save: vi.fn() }));
vi.mock('./desktop', () => ({ extractionRequest: ipc, Channel: class {} }));
vi.mock('./checkpoint', () => ({ loadCheckpoint: async () => undefined, saveCheckpoint: save }));

it('starts with no suggestion, paints eligible slots only and undoes one whole gesture at a time', () => {
  const mask = new ManualMask(new Set([0, 4, 9, 11]));
  expect(mask.result()).toEqual({ slots: [], shared: [], excluded: [] });
  expect(mask.paint([0, 0, 4, 1, 2, 3, 500], 'member')).toBe(true);
  expect(mask.paint([0, 4], 'member')).toBe(false);
  expect(mask.paint([1], 'excluded')).toBe(false);
  mask.paint([4], 'shared');
  mask.paint([9, 11], 'excluded');
  expect(mask.result()).toEqual({ slots: [0, 4], shared: [4], excluded: [9, 11] });
  mask.paint([0, 4, 9], 'remove');
  expect(mask.result()).toEqual({ slots: [], shared: [], excluded: [11] });
  expect(mask.undo()).toBe(true);
  expect(mask.result().shared).toEqual([4]);
  expect(mask.redo()).toBe(true);
  expect(mask.undo()).toBe(true);
  mask.paint([4, 11], 'member');
  expect(mask.canRedo).toBe(false);
  expect(mask.result().shared).toEqual([]);
  expect(mask.result().excluded).toEqual([9]);
});
it('counts only changed work, keeps camera time, pauses exactly once, and separates undo/redo', () => {
  let now = 54;
  const clock = new TrialClock(() => now);
  now += 750;
  clock.record('edits');
  clock.pause();
  now += 60;
  clock.pause();
  clock.record('edits');
  now += 440;
  expect(clock.read()).toEqual({ activeMs: 750, pausedMs: 500, edits: 1, undo: 0, redo: 0 });
  clock.resume();
  now += 25;
  clock.resume();
  clock.record('undo');
  clock.record('redo');
  now += 10;
  expect(clock.read()).toEqual({ activeMs: 785, pausedMs: 500, edits: 1, undo: 1, redo: 1 });
  const before = [{ id: 'a', cells: [0, 1] }],
    after = [{ id: 'a', cells: [0, 2] }];
  for (const op of ['scan', 'confirm']) expect(correction(op, before, after)).toBeUndefined();
  expect(correction('add', before, before)).toBeUndefined();
  expect(correction('subtract', before, after)).toBe('edits');
  expect(correction('guide', before, [{ ...before[0]!, guidance: { shared: [0] } }])).toBe('edits');
  expect(correction('split', before, [...after, { id: 'b', cells: [3] }])).toBe('edits');
  expect(correction('undo', before, before)).toBe('undo');
  expect(correction('redo', before, before)).toBe('redo');
});

const reference: ManualReference = {
  schema: 'owf-manual-reference-v1',
  kind: 'manual',
  snapshotDigest: 'a'.repeat(64),
  slots: [1, 3],
  shared: [1],
  excluded: [7],
  timing: { activeMs: 700, pausedMs: 100, edits: 2, undo: 0, redo: 0 },
};
it('accepts only matching hand-labeled references, never program results, foreign paths or imported scores', () => {
  const read = (value: unknown) => parseReference(JSON.stringify(value), reference.snapshotDigest);
  const legacy = { ...reference, exposure: 'unknown' };
  expect(read(reference)).toEqual(legacy);
  const report = {
    schema: 'owf-benchmark-v1',
    snapshotDigest: reference.snapshotDigest,
    reference: {
      ...reference,
      path: 'unknown',
      timing: { ...reference.timing, extra: 'untrusted' },
    },
    assisted: { kind: 'assisted', slots: [9] },
    score: { iou: 1 },
  };
  expect(read(report)).toEqual(legacy);
  for (const exposure of ['blind', 'practice', 'unknown']) {
    const ref = { ...reference, exposure };
    expect(read(ref)).toEqual(ref);
    expect(read({ ...report, reference: ref })).toEqual(ref);
  }
  for (const exposure of [null, 9, true, ['blind'], {}, 'other', '']) {
    expect(() => read({ ...reference, exposure })).toThrow(/查看状态/);
  }
  expect(() => read(report.assisted)).toThrow(/人工参考/);
  expect(() => read({ ...report, reference: undefined })).toThrow(/人工参考/);
  expect(() => read({ ...reference, kind: 'assisted' })).toThrow();
  expect(() => read({ ...reference, snapshotDigest: 'b'.repeat(64) })).toThrow(/其他选区/);
  expect(() => read({ ...report, snapshotDigest: 'b'.repeat(64) })).toThrow();
  expect(() => read({ ...reference, timing: { ...reference.timing, edits: 0 } })).toThrow();
  expect(() => read({ ...reference, slots: [] })).toThrow();
  expect(() => parseReference('invalid', 'x')).toThrow(/JSON/);
});

it('never grants blind status to a previously displayed result or a normal studio entry', () => {
  const exposures = new ExposureHistory();
  expect(exposures.classify(false, 'a')).toBe('practice');
  expect(exposures.classify(true, '')).toBe('practice');
  expect(exposures.classify(true, 'a')).toBe('blind');
  exposures.reveal('a');
  expect(exposures.classify(true, 'a')).toBe('practice');
  expect(exposures.classify(true, 'b')).toBe('blind');
});

it('reports observed percentage point changes including regressions and leaves missing history blank', () => {
  expect(iouChange(undefined, 0.9)).toBe('—');
  expect(iouChange(null, 0.9)).toBe('—');
  expect(iouChange(0.9, null)).toBe('—');
  expect(iouChange(0.9, 0.9)).toBe('持平');
  expect(iouChange(0.5, 0.9)).toBe('↑ 40.0');
  expect(iouChange(0.9, 0.65)).toBe('↓ 25.0');
  expect(iouChange(0.601, 0.60099)).toBe('↓ <0.1');
});

it('binds a frozen local reference to the current native review without storing original cells, credentials or file paths', async () => {
  const src = recognitionSample('shops');
  const restricted = src.cells.find(([, p]) => p !== 0)![0];
  src.restricted = [[restricted, '受阻']];
  src.geometry = true;
  src.mode = 'lossless';
  const open = {
    revision: 1,
    candidates: [],
    history: [{ op: 'scan' }],
    redoHistory: [],
    canRedo: false,
  };
  ipc.mockImplementation(async (name: string, args: any) => {
    if (name === 'start_recognition') return open;
    if (name === 'review_benchmark')
      return { reference: args.request.reference, path: 'private-output-name' };
  });
  const library = { extractionReceipts: async () => [] } as unknown as AssetLibraryStore;
  const job = new SmartJob(src, library);
  await job.open();
  const digest = job.snapshotDigest;
  expect(digest).toMatch(/^[0-9a-f]{64}$/);
  expect(ipc.mock.calls[0]![1].benchmarkSource).toEqual({
    snapshotDigest: digest,
    restricted: [restricted],
  });
  const ref = { ...reference, snapshotDigest: digest };
  const persisted = save.mock.calls.length;
  expect(await job.benchmark({ reference: ref }, true)).toEqual({ reference: ref });
  expect(ipc.mock.calls[1]).toEqual([
    'review_benchmark',
    {
      scope: expect.any(String),
      revision: 1,
      request: { reference: ref, snapshotDigest: digest, save: true },
    },
  ]);
  ipc.mockResolvedValueOnce({ reference: ref, path: 'folder/benchmark-471.json' });
  expect(await job.benchmark({ reference: ref }, true)).toEqual({
    reference: ref,
    basename: 'benchmark-471.json',
  });
  expect(save.mock.calls).toHaveLength(persisted);
  expect(JSON.stringify(job.getSnapshot())).not.toContain('private-output-name');
  expect(job.getSnapshot().revision).toBe(1);
  job.close();
  await expect(job.benchmark({ reference: ref })).rejects.toThrow();
});
