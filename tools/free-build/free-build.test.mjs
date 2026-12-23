import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { verifyFreeBuildContract } from './verifier.mjs';

const CLI = resolve('tools/free-build/cli.mjs');

test('P1-24 verifies 5-cell drag, single undo, and real .schem + .mcstructure cabin roundtrip', async () => {
  const res = await verifyFreeBuildContract();
  assert.equal(res.ok, true);
  assert.equal(res.dragNetChanged, 5);
  assert.equal(res.singleUndoCount, 5);
  assert.equal(res.cabin.schemReadback.ok, true);
  assert.equal(res.cabin.mcstructureReadback.ok, true);
  assert.equal(res.cabin.schemReadback.doorwayIsAir, true);
  assert.equal(res.cabin.mcstructureReadback.doorwayIsAir, true);
});

test('P1-24 CLI outputs valid JSON and rejects unknown subcommands', () => {
  const out = JSON.parse(execFileSync(process.execPath, [CLI, 'verify'], { encoding: 'utf8' }));
  assert.equal(out.ok, true);
  assert.throws(() => execFileSync(process.execPath, [CLI, 'bad'], { encoding: 'utf8' }));
});
