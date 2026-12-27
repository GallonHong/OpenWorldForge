import { describe, expect, it, vi } from 'vitest';
import type { EditStatus } from '@owf/client';
import { EditorHistory } from './history';

const snapshot = (cursor: number, pending = 0) =>
  ({ token: 1, cursor, pending, undo: cursor > 0, redo: cursor === 0 }) as EditStatus;
describe('one ordered history for viewport and detached details', () => {
  it('interleaves successful world commits and local steps without replaying the previews', async () => {
    const h = new EditorHistory();
    const before = snapshot(0),
      pending = snapshot(0, 9),
      after = snapshot(1);
    h.recorded(before, pending, {
      action: 'tool',
      tool: {
        mode: 'paste',
        target: [1, 1, 1],
        orientation: { rotation: 0, mirror: 'none', include_air: false },
        empty: false,
      },
    });
    expect(h.can('undo', pending)).toBe(false);
    h.recorded(pending, after, { action: 'commit' });
    const change = vi.fn(async () => {}),
      undo = vi.fn(async () => true),
      redo = vi.fn(async () => true);
    h.push({ label: '补选方块', undo, redo });
    expect(await h.move('undo', after, change)).toBe('补选方块');
    expect(change).not.toHaveBeenCalled();
    expect(await h.move('undo', after, change)).toBe('粘贴选区');
    expect(await h.move('redo', before, change)).toBe('粘贴选区');
    expect(await h.move('redo', after, change)).toBe('补选方块');
    expect(undo).toHaveBeenCalledTimes(1);
    expect(redo).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenCalledTimes(2);
  });
  it('discards cancelled proposals, never skips a rejected step or advances twice while pending', async () => {
    const h = new EditorHistory();
    h.recorded(snapshot(0), snapshot(0, 3), {
      action: 'preview',
      stroke: { min: [0, 0, 0], max: [1, 1, 1], brush: { id: 'minecraft:grass' } },
    });
    h.recorded(snapshot(0, 3), snapshot(0), { action: 'cancel' });
    h.recorded(snapshot(0), snapshot(1), {
      action: 'build',
      stroke: { axis: 0, mode: 'erase', samples: [[0, 0, 0]], revision: 0 },
    });
    const after = snapshot(1);
    await expect(
      h.move('undo', after, async () => {
        throw Error('protected');
      }),
    ).rejects.toThrow('protected');
    expect(h.next('undo')).toBe('擦除方块');
    const change = vi.fn(async () => {});
    const first = h.move('undo', after, change);
    await h.move('undo', after, change);
    await first;
    expect(change).toHaveBeenCalledTimes(1);
    expect(h.next('redo')).toBe('擦除方块');
  });
});
