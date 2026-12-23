import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { verifyBlockCatalogContract } from './verifier.mjs';

const CLI = resolve('tools/block-catalog/cli.mjs');

test('P1-22 verifies real bridge_data.json counts and search/collapse/rejection rules', () => {
  const res = verifyBlockCatalogContract();
  assert.equal(res.ok, true);
  assert.equal(res.stats.javaUniqueIds, 1003);
  assert.equal(res.stats.javaTotalStates, 24135);
  assert.equal(res.stats.bedrockUniqueIds, 696);
  assert.equal(res.stats.bedrockTotalStates, 8169);
  assert.equal(res.queries.oakStairsCardCount, 1);
  assert.equal(res.invalidStateRejected, true);
});

test('P1-22 CLI outputs valid JSON and rejects unknown subcommands', () => {
  const out = JSON.parse(execFileSync(process.execPath, [CLI, 'verify'], { encoding: 'utf8' }));
  assert.equal(out.ok, true);
  assert.throws(() => execFileSync(process.execPath, [CLI, 'nope'], { encoding: 'utf8' }));
});
