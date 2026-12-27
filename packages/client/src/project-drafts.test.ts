import { it, expect, vi, beforeEach } from 'vitest';
import { createSchematic, encodeSchematic } from './archivox';
import { DraftWriter, draftInput, draftKey, type DraftEntry } from './project-drafts';
import { groupAt, validGroups } from './groups';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }));
const key = 'a'.repeat(64);
const state = (revision: number, token = revision, pending = 0) => ({
  sourceKey: key,
  name: '石桥',
  edit: { token, revision, pending, dirty: revision > 0 },
});
const row = (revision: number): DraftEntry => ({
  key,
  revision,
  size: 20,
  name: '石桥',
  stamp: 100 + revision,
});
beforeEach(() => invoke.mockReset());

it('deduplicates autosaves, retries the first failure, and captures no pending preview', async () => {
  const saved = vi.fn(),
    error = vi.fn();
  const writer = new DraftWriter(state(0), saved, error);
  writer.update(state(0, 1, 5));
  expect(await writer.flush()).toBe(true);
  expect(invoke).not.toHaveBeenCalled();
  writer.update(state(1, 2));
  invoke.mockRejectedValueOnce(Error('空间不足')).mockResolvedValueOnce(row(1));
  expect(await writer.flush()).toBe(false);
  expect(error).toHaveBeenCalledOnce();
  writer.update(state(1, 3, 1));
  await Promise.all([writer.flush(), writer.flush()]);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenLastCalledWith(
    'save_draft',
    expect.objectContaining({ revision: 1, token: 3 }),
  );
  writer.update(state(1, 4));
  await writer.flush();
  expect(saved).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledTimes(2);
  await writer.discarded(row(1));
  await writer.flush();
  expect(invoke).toHaveBeenCalledTimes(2);
});
it('coalesces stale tokens, ignores old callbacks and retains the disk generation across reopen', async () => {
  const saved = vi.fn(),
    error = vi.fn();
  const input = { ...state(1), draftStamp: 101, edit: { ...state(1).edit, dirty: false } };
  const writer = new DraftWriter(input, saved, error);
  await writer.flush();
  expect(invoke).not.toHaveBeenCalled();
  invoke
    .mockImplementationOnce(async () => {
      writer.update(state(3));
      throw Error('expired');
    })
    .mockResolvedValueOnce(row(3));
  writer.update(state(2));
  expect(await writer.flush()).toBe(true);
  expect(invoke).toHaveBeenLastCalledWith(
    'save_draft',
    expect.objectContaining({ revision: 3, expected: 101 }),
  );
  expect(error).not.toHaveBeenCalled();
  writer.update(state(4));
  invoke.mockImplementationOnce(async () => {
    writer.invalidate();
    return row(4);
  });
  expect(await writer.flush()).toBe(false);
  expect(saved).toHaveBeenCalledOnce();
});
it('reopens a Java OWE1 through the Archivox wrapper and allows a larger OWM1 header only', async () => {
  const original = await encodeSchematic(
    createSchematic({ width: 1, height: 2, length: 1 }, 3465),
    [{ x: 0, y: 1, z: 0, state: 'minecraft:stone' }],
  );
  const b = new Uint8Array(original.length + 10);
  b.set(new TextEncoder().encode('OWE1'));
  new DataView(b.buffer).setUint32(4, original.length, true);
  b.set(original, 8);
  b.set([123, 125], original.length + 8);
  invoke.mockResolvedValueOnce(b.buffer);
  const input = await draftInput({ ...row(2), size: b.length });
  expect(input.draftKey).toBe(key);
  expect(input.draftStamp).toBe(102);
  expect(input.blueprint?.original).toEqual(original);
  expect(new TextDecoder().decode(input.bytes.slice(0, 4))).toBe('OWS1');
  const large = new Uint8Array(18 * 1024 * 1024 + 16);
  large.set(b.slice(0, 8));
  invoke.mockResolvedValueOnce(large.buffer);
  await expect(draftInput({ ...row(1), size: large.length })).rejects.toThrow('大小');
  large.set(new TextEncoder().encode('OWM1'), 8);
  invoke.mockResolvedValueOnce(large.buffer);
  expect((await draftInput({ ...row(1), size: large.length })).bytes.length).toBe(large.length);
  expect(await draftKey('本机工程')).toMatch(/^[a-f0-9]{64}$/);
});
it('uses exact group cells, including negative coordinates and gaps', () => {
  const g = {
    id: 3,
    cells: [
      [-1, 66, 4],
      [1, 66, 4],
    ] as [number, number, number][],
  };
  expect(validGroups([g], 3)).toBe(true);
  expect(validGroups([g], 1)).toBe(false);
  expect(validGroups([g, { ...g, id: 4 }])).toBe(false);
  expect(groupAt({ groups: [g] }, [0, 66, 4])).toBeUndefined();
  expect(groupAt({ groups: [g] }, [-1, 66, 4])).toEqual(g);
});

it('records a foreground first-write receipt once and uses it for the next undo snapshot', async () => {
  const saved = vi.fn();
  const writer = new DraftWriter(state(0, 1), saved, vi.fn());
  const first = await writer.firstWrite();
  expect(first.key).toBe(key);
  expect(first.name).toBe('石桥');
  expect(() => first.accept(row(2))).toThrow('回执');
  first.accept(row(1));
  writer.update(state(1, 2));
  await writer.flush();
  expect(saved).toHaveBeenCalledTimes(1);
  expect(invoke).not.toHaveBeenCalled();
  writer.update(state(2, 3));
  invoke.mockResolvedValueOnce(row(2));
  expect(await writer.flush()).toBe(true);
  expect(invoke).toHaveBeenCalledWith(
    'save_draft',
    expect.objectContaining({ expected: row(1).stamp, revision: 2, token: 3, key }),
  );
  writer.invalidate();
  first.accept(row(1));
  expect(saved).toHaveBeenCalledTimes(2);
});
