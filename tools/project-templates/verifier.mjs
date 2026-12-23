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

const { EmptyProjectSession, pickPlacementTarget, validateProjectCreate } =
  await import('../../packages/client/src/project-templates/index.ts');

export function verifyProjectTemplatesContract() {
  const intent = {
    displayName: '空场景验收',
    templateId: 'blank_world',
    platform: 'java',
    version: '1.20.1',
    origin: [-16, 60, -16],
    size: [32, 16, 32],
    planeY: 64,
    surfaceBlock: null,
  };
  const v = validateProjectCreate(intent);
  const s = EmptyProjectSession.createBlank(intent);
  const reopened = EmptyProjectSession.reopen(JSON.stringify(s.saveArchive()));
  const placeMax = reopened.setBlock([15, 75, 15], 'minecraft:stone');
  const placeOut = reopened.setBlock([16, 64, 0], 'minecraft:stone');
  reopened.removeBlock([15, 75, 15]);
  const parallel = pickPlacementTarget(
    { origin: [0, 66, 0], direction: [1, 0, 0] },
    reopened.getBounds(),
    64,
    new Map(),
  );
  const surfacePriority = pickPlacementTarget(
    { origin: [0.5, 80, 0.5], direction: [0, -1, 0] },
    reopened.getBounds(),
    64,
    new Map([['0,68,0', 'minecraft:stone']]),
  );

  return {
    ok:
      v.ok &&
      v.writableBounds.max[0] === 15 &&
      reopened.getBlockCount() === 0 &&
      placeMax.ok &&
      !placeOut.ok &&
      !parallel.ok &&
      parallel.code === 'parallel_ray' &&
      surfacePriority.source === 'existing_surface',
    bounds: v.writableBounds,
    ephemeralGrid: s.getWorkplaneMeta().ephemeral,
    parallelCode: parallel.code,
    surfacePrioritySource: surfacePriority.source,
  };
}
