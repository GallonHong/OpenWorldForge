import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assignment,
  progress,
  claim,
  release,
  nextAssignment,
  parallelAssignment,
} from './agent-check.mjs';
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
test('parallel rounds are explicit, scoped, ordered and respect pauses', () => {
  const active = manifest + '\nNext: P1-14\nParallel: P1-14 P1-15';
  const a = manifest.replaceAll('1-13', '1-14') + '\nAfter: P1-13\nNext: P1-15';
  const b = manifest.replaceAll('1-13', '1-15') + '\nAfter: P1-14';
  const read = (id) => (id === 'P1-14' ? a : b);
  assert.equal(parallelAssignment(active, 'P1-15', read).round, 'P1-15');
  for (const id of ['P1-13', 'P1-16', '../P1-14'])
    assert.throws(() => parallelAssignment(active, id, read));
  for (const text of [
    manifest,
    active.replace('ACTIVE', 'PAUSED'),
    active.replace('Next: P1-14', 'Next: P1-15'),
    active.replace('P1-14 P1-15', 'P1-14 P1-14'),
  ])
    assert.throws(() => parallelAssignment(text, 'P1-14', read));
  assert.throws(() =>
    parallelAssignment(active, 'P1-15', (id) => read(id).replace('ACTIVE', 'PAUSED')),
  );
  assert.throws(() =>
    parallelAssignment(active, 'P1-15', (id) => read(id).replace('After: P1-14', 'After: P1-11')),
  );
  assert.equal(
    parallelAssignment(active, 'P1-14', () => a.replace('ACTIVE', 'PAUSED')).state,
    'PAUSED',
  );
  assert.throws(() => nextAssignment(active, 'IN_PROGRESS', a));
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
