// Match Three's WebGLRenderer defaults plus the editor's explicit alpha and
// antialias flags. A rejected request must not make Three probe and lock the
// canvas to an unreported default context before we can choose a fallback.
const preferred: WebGLContextAttributes = {
  alpha: true,
  depth: true,
  stencil: false,
  antialias: true,
  premultipliedAlpha: true,
  preserveDrawingBuffer: false,
  powerPreference: 'default',
  failIfMajorPerformanceCaveat: false,
};

export function viewportContext(canvas: HTMLCanvasElement) {
  const reasons: string[] = [];
  const detail = (event: Event) => {
    const message = (event as WebGLContextEvent).statusMessage;
    if (message) reasons.push(message);
  };
  canvas.addEventListener('webglcontextcreationerror', detail);
  if (canvas.dataset) delete canvas.dataset.rendererFallback;
  try {
    for (const antialias of [true, false]) {
      let context: WebGL2RenderingContext | null;
      const before = reasons.length;
      try {
        context = canvas.getContext('webgl2', { ...preferred, antialias });
      } catch (error) {
        reasons.push(String(error));
        context = null;
      }
      if (!context) {
        if (reasons.length === before)
          reasons.push(antialias ? '默认抗锯齿上下文创建失败' : '兼容上下文创建失败');
        continue;
      }
      if (context.isContextLost() || !context.getContextAttributes()) {
        reasons.push('图形上下文已丢失');
        break;
      }
      const fallback = antialias
        ? undefined
        : '三维视口已关闭抗锯齿。首次创建失败，原因是 ' + reasons.join(' / ');
      if (fallback) {
        if (canvas.dataset) canvas.dataset.rendererFallback = fallback;
        console.warn(fallback);
      }
      return { context, antialias, fallback };
    }
    // Recreating the same device cannot help when WebView2 has disabled
    // WebGL for this page. Keep the driver detail local and explain recovery.
    if (reasons.some((s) => s.includes('Web page caused context loss and was blocked'))) {
      console.error('WebGL 2', reasons);
      throw new Error(
        'WebGL 2 已暂停，当前窗口无法显示三维画面。请先保留草稿，再关闭并重新打开 OWF，从「文件 → 最近工程与草稿」继续。',
      );
    }
    const error = new Error(
      '无法启动三维视口（WebGL 2）。请关闭其他占用显卡的窗口后重试。' + reasons.join(' / '),
    );
    console.error(error);
    throw error;
  } finally {
    canvas.removeEventListener('webglcontextcreationerror', detail);
  }
}
