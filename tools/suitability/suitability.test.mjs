import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { verifySuitabilityContract } from './verifier.mjs';

const CLI = resolve('tools/suitability/cli.mjs');

test('P1-26 verifies 3D+2F, 8D+2F, 6D+2F tie-break, and protected exclusion', () => {
  const res = verifySuitabilityContract();
  assert.equal(res.ok, true);
  assert.equal(res.r32.winner, 'A');
  assert.deepEqual(res.r32.scores, [
    ['A', 12],
    ['B', 18],
  ]);
  assert.equal(res.r82.winner, 'B');
  assert.deepEqual(res.r82.scores, [
    ['B', 28],
    ['A', 32],
  ]);
  assert.equal(res.r62.winner, 'A');
  assert.deepEqual(res.r62.scores, [
    ['A', 24],
    ['B', 24],
  ]);
  assert.deepEqual(res.excluded, ['C']);
});

test('P1-26 CLI outputs valid JSON and rejects unknown subcommands', () => {
  const out = JSON.parse(execFileSync(process.execPath, [CLI, 'verify'], { encoding: 'utf8' }));
  assert.equal(out.ok, true);
  assert.throws(() => execFileSync(process.execPath, [CLI, 'nope'], { encoding: 'utf8' }));
});
