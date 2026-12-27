import { afterEach, expect, it, vi } from 'vitest';
import { viewportContext } from './world-context';

afterEach(() => vi.restoreAllMocks());
function subject() {
  const canvas = Object.assign(new EventTarget(), {
    dataset: {} as Record<string, string>,
    getContext: vi.fn(),
  });
  const context = {
    isContextLost: () => false,
    getContextAttributes: () => ({ alpha: true, depth: true }),
  };
  const use = () => viewportContext(canvas as unknown as HTMLCanvasElement);
  return { canvas, context, use };
}

it('首选上下文只请求一次并保持透明、深度和抗锯齿', () => {
  const { canvas, context, use } = subject();
  canvas.dataset.rendererFallback = 'old warning';
  canvas.getContext.mockReturnValue(context);
  const out = use();
  expect(out.context).toBe(context);
  expect(out.fallback).toBeUndefined();
  expect(canvas.dataset.rendererFallback).toBeUndefined();
  expect(canvas.getContext).toHaveBeenCalledExactlyOnceWith(
    'webgl2',
    expect.objectContaining({ alpha: true, depth: true, stencil: false, antialias: true }),
  );
});

it('同画布首次创建被驱动拒绝后仅关闭抗锯齿重试，保留诊断', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { canvas, context, use } = subject();
  canvas.getContext
    .mockImplementationOnce(() => {
      canvas.dispatchEvent(
        Object.assign(new Event('webglcontextcreationerror'), {
          statusMessage: 'OES_packed_depth_stencil support is required.',
        }),
      );
      return null;
    })
    .mockReturnValueOnce(context);
  const result = use();
  expect(result.context).toBe(context);
  expect(canvas.getContext.mock.instances).toEqual([canvas, canvas]);
  expect(canvas.getContext.mock.calls[1]).toEqual([
    'webgl2',
    { ...canvas.getContext.mock.calls[0]![1], antialias: false },
  ]);
  expect(result.antialias).toBe(false);
  expect(result.fallback).toContain('OES_packed_depth_stencil support is required.');
  expect(canvas.dataset.rendererFallback).toBe(result.fallback);
  expect(warn).toHaveBeenCalledWith(result.fallback);
});
it('两次创建失败抛出可读错误，保留原始失败原因且不尝试 WebGL 1', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { canvas, use } = subject();
  canvas.getContext
    .mockImplementationOnce(() => {
      throw Error('blocked by driver');
    })
    .mockReturnValueOnce(null);
  expect(use).toThrow(/无法启动三维视口（WebGL 2）.*重试.*blocked by driver/);
  expect(log).toHaveBeenCalledOnce();
  expect(canvas.getContext.mock.calls.map((x) => x[0])).toEqual(['webgl2', 'webgl2']);
});
it('不向 Three 传入已经丢失的上下文', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { canvas, use } = subject();
  canvas.getContext.mockReturnValue({ isContextLost: () => true });
  expect(use).toThrow('图形上下文已丢失');
  expect(canvas.getContext).toHaveBeenCalledOnce();
});

it('WebView2 持续拒绝本页时给出重开和找回草稿的步骤', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { canvas, use } = subject();
  const statusMessage = 'Web page caused context loss and was blocked';
  canvas.getContext.mockImplementation(() => {
    canvas.dispatchEvent(Object.assign(new Event('webglcontextcreationerror'), { statusMessage }));
    return null;
  });
  expect(use).toThrow(/WebGL 2.*重新打开 OWF.*最近工程与草稿/);
  expect(canvas.getContext).toHaveBeenCalledTimes(2);
  expect(log).toHaveBeenCalledWith('WebGL 2', [statusMessage, statusMessage]);
});
