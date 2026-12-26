import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { verifyS07Equivalence, verifyS08DualReplicas } from './verifier.mjs';

const CLI = resolve('tools/district-scenarios/cli.mjs');

test('S07 equivalence matches across forward/reverse/whole and passes P1-15 MCP validator', () => {
  const res = verifyS07Equivalence();
  assert.equal(res.ok, true);
  assert.equal(res.digestMatch, true);
  assert.equal(res.mcpValidationOk, true);
  assert.equal(res.deduplicatedCount, 11);
  assert.equal(res.changedCount, 227);
  assert.ok(res.arnisCanonicalSha256);
});

test('S08 writes dual .schem replicas in Chinese temp dir, refuses overwrite, and keeps client gaps explicit', async () => {
  const base = mkdtempSync(join(tmpdir(), 'owf-河湾导出-'));
  try {
    const res = await verifyS08DualReplicas(base);
    assert.equal(res.ok, true);
    assert.equal(res.roundtripVerified, true);
    assert.equal(res.sourceWorldUntouched, true);
    assert.equal(res.clientChecklistAllUnverified, true);
    assert.equal(existsSync(res.written.beforePath), true);
    assert.equal(existsSync(res.written.afterPath), true);
    assert.equal(existsSync(res.written.manifestPath), true);

    await assert.rejects(() => verifyS08DualReplicas(base), /拒绝覆盖/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('district-scenarios CLI executes verify-s07 and rejects unknown subcommands', () => {
  const out = JSON.parse(execFileSync(process.execPath, [CLI, 'verify-s07'], { encoding: 'utf8' }));
  assert.equal(out.ok, true);
  assert.throws(() => execFileSync(process.execPath, [CLI, 'invalid'], { encoding: 'utf8' }));
});
