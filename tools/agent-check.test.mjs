import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assignment, progress, claim, release, nextAssignment } from './agent-check.mjs';
const manifest =
  'Round: P1-13\nRevision: 1\nState: ACTIVE\ngemini: feature/p1-13-shelf\ncodex: feature/p1-13-core';
test('only distinct scoped feature branches can be assigned', () => {
  assert.equal(assignment(manifest).branches.gemini, 'feature/p1-13-shelf');
  for (const s of ['main', 'feature/p1-13-core', 'feature/p1-12-shelf', 'feature/p1-13-../x'])
    assert.throws(() => assignment(manifest.replace('feature/p1-13-shelf', s)));
  assert.throws(() => assignment(manifest + '\nState: PAUSED'));
  assert.equal(assignment(manifest.replace('ACTIVE', 'PAUSED')).state, 'PAUSED');
});
test('do not repeat submitted or blocked work until a revision changes', () => {
  assert.equal(progress(null, '1'), 'NEW');
  for (const s of ['READY_FOR_REVIEW', 'BLOCKED', 'IN_PROGRESS']) {
    const report = 'Revision: 1\r\nStatus: ' + s;
    assert.equal(progress(report, '1'), s);
    assert.equal(progress(report, '2'), 'REVISED');
  }
  assert.throws(() => progress('Revision: 2\nStatus: IN_PROGRESS', '1'));
  assert.throws(() => progress('Revision: 1\nStatus: PUSH_MAIN', '1'));
});
test('next work requires own completed handoff, active main and matching predecessor', () => {
  const active = manifest + '\nNext: P1-14';
  const next = manifest.replaceAll('1-13', '1-14') + '\nAfter: P1-13';
  const ready = 'READY_FOR_REVIEW';
  for (const state of ['NEW', 'IN_PROGRESS', 'REVISED', 'BLOCKED'])
    assert.throws(() => nextAssignment(active, state, next));
  assert.throws(() => nextAssignment(active.replace('ACTIVE', 'PAUSED'), ready, next));
  assert.throws(() => nextAssignment(active, ready, next.replace('After: P1-13', 'After: P1-12')));
  assert.throws(() => nextAssignment(manifest, ready, next));
  assert.equal(nextAssignment(active, ready, next).branches.codex, 'feature/p1-14-core');
  assert.equal(nextAssignment(active, ready, next.replace('ACTIVE', 'PAUSED')).state, 'PAUSED');
});
test('concurrent runs cannot claim or release the same task', () => {
  const dir = mkdtempSync(join(tmpdir(), 'owf-check-'));
  const file = join(dir, 'worker.lock');
  const token = claim(file);
  assert.ok(token);
  assert.equal(claim(file), null);
  assert.throws(() => release(file, 'wrong'));
  assert.equal(claim(file), null);
  release(file, token);
  const next = claim(file);
  assert.ok(next);
  release(file, next);
  rmdirSync(dir);
});
