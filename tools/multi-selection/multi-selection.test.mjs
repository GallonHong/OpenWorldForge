import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { verifyMultiSelectionContract } from './verifier.mjs';

const CLI = resolve('tools/multi-selection/cli.mjs');

test('P1-21 stone-gate multi-selection verifies 12 -> 14 -> 14 -> 13 and hole protection', () => {
  const res = verifyMultiSelectionContract();
  assert.equal(res.ok, true);
  assert.deepEqual(res.counts, {
    initial: 12,
    afterAppend: 14,
    afterDuplicate: 14,
    afterSubtractGold: 13,
  });
  assert.deepEqual(res.pagesAfterInitial, ['-1,4,0', '0,4,0']);
  assert.equal(res.holeProtectionCheck.ok, true);
  assert.equal(res.selectedProtectionCheck.ok, false);
  assert.equal(res.selectedProtectionCheck.zeroWrite, true);
  assert.deepEqual(res.selectedProtectionCheck.conflictCoords, [[1, 70, 0]]);
  assert.deepEqual(res.undoSequence, [14, 14, 12, 0]);
});

test('P1-21 CLI outputs valid JSON and rejects unknown subcommands', () => {
  const out = JSON.parse(execFileSync(process.execPath, [CLI, 'verify'], { encoding: 'utf8' }));
  assert.equal(out.ok, true);
  assert.throws(() => execFileSync(process.execPath, [CLI, 'bad'], { encoding: 'utf8' }));
});
