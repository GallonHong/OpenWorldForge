import { afterEach, expect, it, vi } from 'vitest';
import { worldFrameSubmission } from './world-frame';

afterEach(() => vi.unstubAllGlobals());
function clock() {
  const queue = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => {
    queue.set(id, f);
    return id++;
  });
  vi.stubGlobal('cancelAnimationFrame', (n: number) => queue.delete(n));
  return () => {
    for (const [n, f] of [...queue]) {
      queue.delete(n);
      f(0);
    }
  };
}
it('多次编辑、异步纹理和切窗只提交最新帧，下一帧仍可绘制', async () => {
  const tick = clock(),
    values: string[] = [];
  let state = 'editing';
  const renderer = worldFrameSubmission(() => values.push(state));
  renderer.submit(true);
  await Promise.resolve();
  state = 'texture';
  renderer.submit(true);
  state = 'rebased';
  renderer.submit(true);
  expect(values).toHaveLength(0);
  tick();
  expect(values).toEqual(['rebased']);
  state = 'undo';
  renderer.submit(true);
  tick();
  expect(values).toEqual(['rebased', 'undo']);
});
it('离开世界后即刻绘制，取消旧回调和处置后任务', () => {
  const tick = clock(),
    draw = vi.fn();
  const renderer = worldFrameSubmission(draw);
  renderer.submit(true);
  renderer.submit(false);
  expect(draw).toHaveBeenCalledOnce();
  tick();
  expect(draw).toHaveBeenCalledOnce();
  renderer.submit(true);
  renderer.dispose();
  renderer.submit(false);
  tick();
  expect(draw).toHaveBeenCalledOnce();
});
it('渲染器报错原样传递，下一次提交仍可调度', () => {
  const tick = clock(),
    draw = vi.fn().mockImplementationOnce(() => {
      throw Error('driver error');
    });
  const renderer = worldFrameSubmission(draw);
  renderer.submit(true);
  expect(tick).toThrow('driver error');
  renderer.submit(true);
  tick();
  expect(draw).toHaveBeenCalledTimes(2);
});
