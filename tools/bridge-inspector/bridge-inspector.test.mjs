import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  buildSyntheticTowerBridgeFixture,
  compareJavaAndBedrockTowerBridge,
} from './arnis-compare.mjs';

const CLI = resolve('tools/bridge-inspector/cli.mjs');

test('reuses Arnis auditTowerBridgeProfiles separately for Java and Bedrock 3DMR 122', () => {
  const res = compareJavaAndBedrockTowerBridge(
    buildSyntheticTowerBridgeFixture('java'),
    buildSyntheticTowerBridgeFixture('bedrock-122'),
  );
  assert.equal(res.readOnly, true);
  assert.equal(res.neverAutoMutateOriginal, true);
  assert.equal(res.java.frame.walkwayY, -22);
  assert.equal(res.java.frame.eastOffset, 4);
  assert.equal(res.bedrock122.frame.walkwayY, -17);
  assert.equal(res.bedrock122.frame.eastOffset, 6);
  assert.equal(res.java.axialProfile.deck.solid, 45);
  assert.equal(res.bedrock122.axialProfile.deck.solid, 45);
  assert.equal(res.java.walkwayInteriorStatus, 'unknown_requires_client_walkthrough');
  assert.equal(res.bedrock122.walkwayInteriorStatus, 'unknown_requires_client_walkthrough');
});

test('bridge-inspector CLI outputs valid JSON and rejects unknown subcommands', () => {
  const out = JSON.parse(
    execFileSync(process.execPath, [CLI, 'audit-fixtures'], { encoding: 'utf8' }),
  );
  assert.equal(out.schema, 1);
  assert.equal(out.readOnly, true);
  assert.throws(() => execFileSync(process.execPath, [CLI, 'bad'], { encoding: 'utf8' }));
});
