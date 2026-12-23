import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { verifyRoadStylesContract } from './verifier.mjs';

const CLI = resolve('tools/road-styles/cli.mjs');

test('P1-18 verifier passes S03 and S04 road contract invariants matching Rust Transition::fit/at', () => {
  const res = verifyRoadStylesContract();
  assert.equal(res.ok, true);
  assert.equal(res.s03Ok, true);
  assert.equal(res.cancelZeroWrite, true);
  assert.deepEqual(res.standard.outer, [2, 9, 2]);
  assert.deepEqual(res.standard.interior, [2, 7, 2]);
  assert.equal(res.standard.effectiveRun, 8);
  assert.deepEqual(res.standard.northWidths, [7, 7, 7, 9, 9, 9, 9, 9]);
  assert.deepEqual(res.standard.southWidths, [7, 7, 7, 9, 9, 9, 9, 9]);
  assert.equal(res.standard.deckCells, 187);
  assert.equal(res.standard.deckPages, 4);
  assert.equal(res.opening12.ok, false);
  assert.equal(res.opening12.zeroWrite, true);
  assert.equal(res.opening12.errorCode, 'half_block_shift');
  assert.equal(res.opening12.centerlineShift, 0.5);
  assert.ok(res.opening12.suggestedFix.includes('11 或 13'));
  assert.equal(res.opening13.ok, true);
  assert.equal(res.opening13.effectiveRun, 0);
  assert.equal(res.opening13.allNine, true);
  assert.deepEqual(res.longApproach.northWidths, [7, 7, 7, 9, 9, 9, 9, 9, 9, 9, 9, 9]);
  assert.deepEqual(res.longApproach.southWidths, [7, 7, 7, 9, 9, 9, 9, 9, 9, 9, 9, 9]);
  assert.deepEqual(res.mirroredOuter, [3, 9, 1]);
  assert.deepEqual(res.mirroredNorthWidths, [7, 7, 7, 9, 9, 9, 9, 9]);
  assert.deepEqual(res.mirroredSouthWidths, [7, 7, 7, 9, 9, 9, 9, 9, 9, 9]);
  assert.equal(res.shortApproachBlocked[0].end, 'north');
  assert.equal(res.shortApproachBlocked[0].deficit, 4);
});

test('P1-18 CLI outputs valid JSON and rejects unknown subcommands', () => {
  const out = JSON.parse(execFileSync(process.execPath, [CLI, 'verify'], { encoding: 'utf8' }));
  assert.equal(out.ok, true);
  assert.throws(() => execFileSync(process.execPath, [CLI, 'nope'], { encoding: 'utf8' }));
});
