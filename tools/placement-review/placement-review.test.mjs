import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { verifyPlacementReviewContract } from './verifier.mjs';

const CLI = resolve('tools/placement-review/cli.mjs');

test('P1-27 verifies fallback orientation, failure codes, protection, and single undo', () => {
  const res = verifyPlacementReviewContract();
  assert.equal(res.ok, true);
  assert.notEqual(res.fallbackRotation, 0);
  assert.deepEqual(res.failureCodes, [
    'missing_entrance_marker',
    'stale_request',
    'search_budget_exceeded',
    'search_budget_exceeded',
  ]);
  assert.ok(res.checkedNodes.b19 <= 19);
  assert.ok(res.checkedNodes.b20 <= 20);
  assert.equal(res.undone, true);
});

test('P1-27 CLI outputs valid JSON and rejects unknown subcommands', () => {
  const out = JSON.parse(execFileSync(process.execPath, [CLI, 'verify'], { encoding: 'utf8' }));
  assert.equal(out.ok, true);
  assert.throws(() => execFileSync(process.execPath, [CLI, 'nope'], { encoding: 'utf8' }));
});
