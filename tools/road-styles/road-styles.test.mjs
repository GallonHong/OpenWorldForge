import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { verifyRoadStylesContract } from './verifier.mjs';

const CLI = resolve('tools/road-styles/cli.mjs');

test('P1-18 verifier passes S03 and S04 road contract invariants', () => {
  const res = verifyRoadStylesContract();
  assert.equal(res.ok, true);
  assert.equal(res.s03Ok, true);
  assert.equal(res.cancelZeroWrite, true);
  assert.deepEqual(res.standard.outer, [2, 9, 2]);
  assert.deepEqual(res.standard.interior, [2, 7, 2]);
  assert.equal(res.standard.deckCells, 187);
  assert.equal(res.standard.deckPages, 4);
  assert.deepEqual(res.mirroredOuter, [3, 9, 1]);
  assert.equal(res.shortApproachBlocked[0].end, 'north');
  assert.equal(res.shortApproachBlocked[0].deficit, 4);
});

test('P1-18 CLI outputs valid JSON and rejects unknown subcommands', () => {
  const out = JSON.parse(execFileSync(process.execPath, [CLI, 'verify'], { encoding: 'utf8' }));
  assert.equal(out.ok, true);
  assert.throws(() => execFileSync(process.execPath, [CLI, 'nope'], { encoding: 'utf8' }));
});
