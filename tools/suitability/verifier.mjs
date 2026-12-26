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

const { evaluateSuitability, S1898_HAND_CANDIDATES, SUITABILITY_PRESETS } =
  await import('../../packages/client/src/suitability/index.ts');

export function verifySuitabilityContract() {
  const r32 = evaluateSuitability(S1898_HAND_CANDIDATES, SUITABILITY_PRESETS.warehouse);
  const r82 = evaluateSuitability(S1898_HAND_CANDIDATES, SUITABILITY_PRESETS.residence);
  const r62 = evaluateSuitability(S1898_HAND_CANDIDATES, {
    id: 'custom',
    label: '平分',
    distanceWeight: 6,
    earthworkWeight: 2,
  });
  return {
    ok:
      r32.winnerId === 'A' &&
      r32.ranked[0].totalScore === 12 &&
      r32.ranked[1].totalScore === 18 &&
      r82.winnerId === 'B' &&
      r82.ranked[0].totalScore === 28 &&
      r82.ranked[1].totalScore === 32 &&
      r62.winnerId === 'A' &&
      r62.ranked[0].totalScore === 24 &&
      r62.ranked[1].totalScore === 24 &&
      r32.excluded[0].id === 'C',
    r32: { winner: r32.winnerId, scores: r32.ranked.map((c) => [c.id, c.totalScore]) },
    r82: { winner: r82.winnerId, scores: r82.ranked.map((c) => [c.id, c.totalScore]) },
    r62: { winner: r62.winnerId, scores: r62.ranked.map((c) => [c.id, c.totalScore]) },
    excluded: r32.excluded.map((c) => c.id),
  };
}
