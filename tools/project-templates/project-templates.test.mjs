import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { verifyProjectTemplatesContract } from './verifier.mjs';

const CLI = resolve('tools/project-templates/cli.mjs');

test('P1-23 verifies 32x16x32 empty scene, bounds, parallel ray, and surface priority', () => {
  const res = verifyProjectTemplatesContract();
  assert.equal(res.ok, true);
  assert.deepEqual(res.bounds, { min: [-16, 60, -16], max: [15, 75, 15] });
  assert.equal(res.ephemeralGrid, true);
  assert.equal(res.parallelCode, 'parallel_ray');
  assert.equal(res.surfacePrioritySource, 'existing_surface');
});

test('P1-23 CLI outputs valid JSON and rejects unknown subcommands', () => {
  const out = JSON.parse(execFileSync(process.execPath, [CLI, 'verify'], { encoding: 'utf8' }));
  assert.equal(out.ok, true);
  assert.throws(() => execFileSync(process.execPath, [CLI, 'bad'], { encoding: 'utf8' }));
});
