import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { verifyDistrictGraphContract } from './verifier.mjs';

test('P1-28 verifies bridge taper, partial recompute, recolor cache, conflicts, and determinism', () => {
  const res = verifyDistrictGraphContract();
  assert.equal(res.ok, true);
  assert.deepEqual(res.bridgeTransitionWidths, [7, 7, 7, 9, 9, 9, 9, 9]);
  assert.equal(res.backtracks, 1);
  assert.equal(res.porchAndTreePreserved, true);
  assert.equal(res.recolorNoResiting, true);
  assert.equal(res.deterministic, true);
  assert.equal(res.badBridgeCode, 'infeasible_bridge_approach');
  assert.equal(res.lockedConflictCode, 'shared_access_conflict');
  assert.equal(res.evenFacadeCode, 'even_facade_center_conflict');
  assert.equal(res.staleReason, 'stale_generation');
});

test('P1-28 CLI outputs valid JSON and rejects unknown subcommands', () => {
  const stdout = execFileSync(process.execPath, ['tools/district-graph/cli.mjs', 'verify'], {
    encoding: 'utf8',
  });
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.ok, true);

  assert.throws(() => {
    execFileSync(process.execPath, ['tools/district-graph/cli.mjs', 'nope'], {
      encoding: 'utf8',
    });
  });
});
