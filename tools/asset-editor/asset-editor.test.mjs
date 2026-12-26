import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildTowerBridgeComparisonNote,
  loadSmartBridgeFixture,
  runOfflineS01S02Check,
  validateUpgradePayload,
} from './verifier.mjs';

test('loads contracts/smart-bridge.example.json and verifies 187 deck cells across 4 pages', () => {
  const res = loadSmartBridgeFixture();
  assert.equal(res.fixture.assetId, 'harbor-bridge');
  assert.equal(res.measuredDeckCells, 187);
  assert.equal(res.measuredDeckPages, 4);
});

test('runs S01-S02 offline verification and rejects missing part IDs without fuzzy fallback', () => {
  const report = runOfflineS01S02Check();
  assert.equal(report.s01.passed, true);
  assert.equal(report.s02.passed, true);
  assert.equal(report.s02.aVersionAfterUpgrade, 1);
  assert.equal(report.s02.bVersionAfterUpgrade, 2);
  assert.equal(report.missingPartRefusal.canApply, false);
  assert.equal(report.missingPartRefusal.conflictCoords[0].reason, 'missing_part_id');
  const note = buildTowerBridgeComparisonNote();
  assert.equal(note.realWorldReference.threeDmrId, 122);
  assert.equal(note.syntheticFixture.verifiedRealWorld, false);
});

test('CLI executes demo, verify-fixture, and verify-upgrade including Chinese temp paths', () => {
  const out = execFileSync(process.execPath, ['tools/asset-editor/cli.mjs', 'demo', '--json'], {
    encoding: 'utf8',
  });
  const parsed = JSON.parse(out);
  assert.equal(parsed.fixture.deckCells, 187);
  assert.equal(parsed.s02.bVersionAfterUpgrade, 2);

  const dir = mkdtempSync(join(tmpdir(), 'owf-智能资产-'));
  try {
    const file = join(dir, '升级结果.json');
    writeFileSync(file, JSON.stringify(parsed.s02.preview), 'utf8');
    const verifyOut = execFileSync(
      process.execPath,
      ['tools/asset-editor/cli.mjs', 'verify-upgrade', '--input', file, '--json'],
      { encoding: 'utf8' },
    );
    const verified = JSON.parse(verifyOut);
    assert.equal(verified.valid, true);
    assert.equal(verified.affectedCount, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects malformed upgrade payloads and unknown CLI arguments', () => {
  assert.throws(() => validateUpgradePayload({ schema: 2 }), /schema/);
  assert.throws(
    () =>
      execFileSync(process.execPath, ['tools/asset-editor/cli.mjs', '--unknown-flag'], {
        encoding: 'utf8',
        stdio: 'pipe',
      }),
    /Command failed/,
  );
});
