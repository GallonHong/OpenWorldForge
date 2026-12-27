// Only the main colour pass is deferred. The scene graph, edit state, CPU
// raycasts and explicit offscreen passes continue to update synchronously.
export function worldFrameSubmission(draw: () => void) {
  let pending: number | undefined;
  let disposed = false;
  function cancel() {
    if (pending !== undefined) cancelAnimationFrame(pending);
    pending = undefined;
  }
  return {
    submit(streamed: boolean) {
      if (disposed) return;
      if (!streamed) {
        cancel();
        draw();
      } else if (pending === undefined) {
        pending = requestAnimationFrame(() => {
          pending = undefined;
          if (!disposed) draw();
        });
      }
    },
    dispose() {
      disposed = true;
      cancel();
    },
  };
}
