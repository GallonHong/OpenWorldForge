import { it, expect, vi } from 'vitest';
import { terrainQueue, terrainOverlay } from './terrain-feedback';
import * as T from 'three';

it('coalesces drags, never overlaps requests and discards responses after cancel', async () => {
  vi.useFakeTimers();
  try {
    const waiting: ((s: { columns: [] }) => void)[] = [];
    const draw = vi.fn(),
      calls: number[] = [];
    const queue = terrainQueue(
      (e) =>
        new Promise((resolve) => {
          calls.push(e.hitY);
          waiting.push(resolve);
        }),
      draw,
    );
    const sample = (y: number) =>
      queue.push(() => ({ start: [0, 0], end: [0, 0], samples: [[0, 0]], hitY: y }));
    sample(1);
    sample(2);
    await vi.advanceTimersByTimeAsync(110);
    expect(calls).toEqual([2]);
    sample(3);
    sample(4);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toEqual([2]);
    queue.cancel();
    sample(5);
    waiting[0]!({ columns: [] });
    await vi.advanceTimersByTimeAsync(111);
    expect(draw).not.toHaveBeenCalled();
    expect(calls).toEqual([2, 5]);
    waiting[1]!({ columns: [] });
    await vi.advanceTimersByTimeAsync(1);
    expect(draw).toHaveBeenCalledTimes(1);
    sample(6);
    queue.cancel();
    await vi.advanceTimersByTimeAsync(200);
    expect(calls).toEqual([2, 5]);
  } finally {
    vi.useRealTimers();
  }
});

it('displays changed spans in local renderer coordinates and frees the overlay', () => {
  const scene = new T.Scene();
  const overlay = terrainOverlay(scene);
  expect(scene.children).toHaveLength(0);
  overlay.draw(
    [
      [-1234, 22, -8, -6],
      [-1233, 23, 3, 0],
      [-1233, 24, 5, 5],
    ],
    new T.Vector3(-1235, -2, 21),
  );
  const boxes = scene.children[0] as T.InstancedMesh;
  expect(boxes.count).toBe(2);
  const m = new T.Matrix4();
  boxes.getMatrixAt(0, m);
  expect(new T.Vector3().setFromMatrixPosition(m).toArray()).toEqual([1.5, -4, 1.5]);
  expect(m.elements[5]).toBe(2);
  boxes.getMatrixAt(1, m);
  expect(m.elements[5]).toBe(3);
  overlay.hide();
  expect(boxes.visible).toBe(false);
  overlay.dispose();
  expect(scene.children).toHaveLength(0);
});
