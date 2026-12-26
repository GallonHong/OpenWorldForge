// Use the desktop's actual outline and re-selection decisions, without a UI
// or a persistent asset session. Only aggregate counts leave this process.
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(id, ctx, next) {
    if (id.startsWith('.') && ctx.parentURL?.startsWith('file:')) {
      const url = new URL(id + '.ts', ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(id, ctx);
  },
});
const { describeObservation } =
  await import('../../packages/client/src/world-browser/preflight.ts');
const { bounds, min, size, blocked, solid, candidates } = JSON.parse(readFileSync(0, 'utf8'));
// Only the boolean solidity test is needed by describeObservation. No source
// block properties, original block IDs or entity payloads are transported.
const mask = { min, size, blocked, cells: solid.map((i) => [i, 1]) };
const { items } = describeObservation(mask, { bounds, subtract: [] }, candidates);
const adjustable = items.filter((item) => item.adjustment);
console.log(
  JSON.stringify({
    blocked: blocked.length,
    candidates: items.length,
    reselect: adjustable.filter((item) => !item.incomplete).length,
    extend: adjustable.filter((item) => item.incomplete).length,
  }),
);
