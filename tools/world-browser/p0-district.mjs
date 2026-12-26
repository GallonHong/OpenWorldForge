// Use exactly the desktop's tile planner. No map payload enters Node.
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(id, ctx, next) {
    if (id.startsWith('.') && ctx.parentURL?.startsWith('file:')) {
      for (const suffix of ['.ts', '/index.ts']) {
        const target = new URL(id + suffix, ctx.parentURL);
        if (existsSync(target)) return next(target.href, ctx);
      }
    }
    return next(id, ctx);
  },
  load(url, ctx, next) {
    if (url.startsWith('file:') && url.endsWith('.json'))
      return next(url, { ...ctx, importAttributes: { type: 'json' } });
    return next(url, ctx);
  },
});
const { districtTiles } = await import('../../packages/client/src/world-browser/district.ts');
const scope = JSON.parse(readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify(districtTiles(scope)));
