import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { verifyWorldBrowserContract } from './verifier.mjs';

const CLI = resolve('tools/world-browser/cli.mjs');

test('P1-25 verifies negative/512 seams, stale rejection, read-only SHA, and 1024^2 vs 4096^2 bench', async () => {
  const res = await verifyWorldBrowserContract();
  assert.equal(res.ok, true);
  assert.equal(res.sourceUnchanged, true);
  assert.equal(res.staleDiscarded, 'stale_generation');
  assert.equal(res.edges[0].regionFile, 'r.-1.-1.mca');
  assert.equal(res.edges[2].regionFile, 'r.0.0.mca');
  assert.equal(res.edges[3].regionFile, 'r.1.1.mca');
});

test('P1-25 CLI outputs valid JSON and rejects unknown subcommands', () => {
  const out = JSON.parse(execFileSync(process.execPath, [CLI, 'verify'], { encoding: 'utf8' }));
  assert.equal(out.ok, true);
  assert.throws(() => execFileSync(process.execPath, [CLI, 'nope'], { encoding: 'utf8' }));
});
