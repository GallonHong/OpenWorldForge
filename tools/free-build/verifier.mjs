import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(id, ctx, next) {
    if (id.startsWith('.') && ctx.parentURL?.startsWith('file:')) {
      for (const suffix of ['.ts', '/index.ts']) {
        const url = new URL(id + suffix, ctx.parentURL);
        if (existsSync(url)) return next(url.href, ctx);
      }
    }
    return next(id, ctx);
  },
});

const { FreeBuildSession, verifyDualPlatformCabinExport } =
  await import('../../packages/client/src/free-build/index.ts');

export async function verifyFreeBuildContract() {
  const s = new FreeBuildSession();
  s.beginGesture('place');
  for (const x of [-2, -2, -1, 0, 0, 1, 2, 2]) s.sampleHit([x, 64, 0]);
  const drag = s.commitGesture();
  const undone = s.undo();

  const cabin = await verifyDualPlatformCabinExport();
  return {
    ok: drag.ok && drag.netChanged === 5 && undone === 5 && s.getBlockCount() === 0 && cabin.ok,
    dragNetChanged: drag.netChanged,
    singleUndoCount: undone,
    cabin,
  };
}
