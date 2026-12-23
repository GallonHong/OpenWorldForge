import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { deflateRawSync, deflateSync, gzipSync } from 'node:zlib';
import { TOWER_BRIDGE_SPEC } from '../arnis/upstream.mjs';
import {
  buildSyntheticTowerBridgeFixture,
  compareJavaAndBedrockTowerBridge,
  compareTowerBridgeTargets,
} from './arnis-compare.mjs';

const CLI = resolve('tools/bridge-inspector/cli.mjs');
const NBTIFY_ENTRY = new URL(
  '../../packages/client/node_modules/nbtify/dist/index.js',
  import.meta.url,
);
const ZIPJS_ENTRY = new URL(
  '../../packages/client/node_modules/@zip.js/zip.js/index.js',
  import.meta.url,
);

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function encodeVarint(n) {
  let v = BigInt(n);
  const bytes = [];
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function buildSingleBlockSstable(entries) {
  const encodeBlock = (kvs) => {
    const parts = [];
    for (const { key, value } of kvs) {
      parts.push(encodeVarint(0), encodeVarint(key.length), encodeVarint(value.length), key, value);
    }
    const restarts = Buffer.alloc(8);
    restarts.writeUInt32LE(0, 0);
    restarts.writeUInt32LE(1, 4);
    parts.push(restarts);
    return Buffer.concat(parts);
  };
  const dataPayload = deflateRawSync(encodeBlock(entries));
  const dataBlock = Buffer.concat([dataPayload, Buffer.from([4, 0, 0, 0, 0])]);
  const lastKey = entries[entries.length - 1].key;
  const handle = Buffer.concat([encodeVarint(0), encodeVarint(dataPayload.length)]);
  const indexPayload = encodeBlock([{ key: lastKey, value: handle }]);
  const indexBlock = Buffer.concat([indexPayload, Buffer.from([0, 0, 0, 0, 0])]);
  const metaPayload = encodeBlock([]);
  const metaBlock = Buffer.concat([metaPayload, Buffer.from([0, 0, 0, 0, 0])]);
  const footer = Buffer.alloc(48);
  const metaHandle = Buffer.concat([
    encodeVarint(dataBlock.length + indexBlock.length),
    encodeVarint(metaPayload.length),
  ]);
  const indexHandle = Buffer.concat([
    encodeVarint(dataBlock.length),
    encodeVarint(indexPayload.length),
  ]);
  metaHandle.copy(footer, 0);
  indexHandle.copy(footer, metaHandle.length);
  footer.writeBigUInt64LE(0xdb4775248b80fb57n, 40);
  return Buffer.concat([dataBlock, indexBlock, metaBlock, footer]);
}

function buildInternalKey(userKey) {
  const tag = Buffer.alloc(8);
  tag.writeBigUInt64LE((1n << 8n) | 1n, 0);
  return Buffer.concat([userKey, tag]);
}

async function createSyntheticWorldTargets(dir) {
  const nbt = await import(NBTIFY_ENTRY.href);
  const zip = await import(ZIPJS_ENTRY.href);

  // Minimal readable Java world folder.
  const javaDir = join(dir, 'java-world');
  mkdirSync(join(javaDir, 'region'), { recursive: true });
  const levelBytes = await nbt.write(
    {
      Data: {
        LevelName: 'BridgeFixtureJava',
        DataVersion: new nbt.Int32(4189),
        SpawnX: new nbt.Int32(0),
        SpawnY: new nbt.Int32(1),
        SpawnZ: new nbt.Int32(0),
      },
    },
    { endian: 'big', compression: null, bedrockLevel: false },
  );
  writeFileSync(join(javaDir, 'level.dat'), gzipSync(levelBytes));

  const chunkBytes = await nbt.write(
    {
      xPos: new nbt.Int32(0),
      zPos: new nbt.Int32(0),
      sections: [
        {
          Y: new nbt.Int8(0),
          block_states: { palette: [{ Name: 'minecraft:stone' }] },
        },
      ],
    },
    { endian: 'big', compression: null, bedrockLevel: false },
  );
  const compressed = deflateSync(chunkBytes);
  const sectors = Math.ceil((compressed.byteLength + 5) / 4096);
  const mca = Buffer.alloc((2 + sectors) * 4096);
  mca.writeUInt32BE((2 << 8) | sectors, 0);
  mca.writeUInt32BE(compressed.byteLength + 1, 8192);
  mca[8196] = 2;
  compressed.copy(mca, 8197);
  const mcaPath = join(javaDir, 'region', 'r.0.0.mca');
  writeFileSync(mcaPath, mca);

  // Minimal readable Bedrock .mcworld archive.
  const stoneNbt = Buffer.from(
    await nbt.write(
      { name: 'minecraft:stone', states: {}, version: new nbt.Int32(18168865) },
      { endian: 'little', compression: null, bedrockLevel: false },
    ),
  );
  const l0Count = Buffer.alloc(4);
  l0Count.writeUInt32LE(1, 0);
  const subchunk = Buffer.concat([Buffer.from([9, 1, 0, 0]), stoneNbt]);
  const key = Buffer.alloc(10);
  key.writeInt32LE(0, 0);
  key.writeInt32LE(0, 4);
  key[8] = 47;
  key.writeInt8(0, 9);
  const ldb = buildSingleBlockSstable([{ key: buildInternalKey(key), value: subchunk }]);

  const bedrockPayload = Buffer.from(
    await nbt.write(
      { LevelName: 'BridgeFixtureBedrock', StorageVersion: new nbt.Int32(10) },
      { endian: 'little', compression: null, bedrockLevel: false },
    ),
  );
  const hdr = Buffer.alloc(8);
  hdr.writeUInt32LE(10, 0);
  hdr.writeUInt32LE(bedrockPayload.byteLength, 4);
  const writer = new zip.ZipWriter(new zip.Uint8ArrayWriter());
  await writer.add('levelname.txt', new zip.TextReader('BridgeFixtureBedrock'));
  await writer.add(
    'level.dat',
    new zip.Uint8ArrayReader(new Uint8Array(Buffer.concat([hdr, bedrockPayload]))),
  );
  await writer.add('db/CURRENT', new zip.TextReader('MANIFEST-000001\n'));
  await writer.add('db/MANIFEST-000001', new zip.Uint8ArrayReader(new Uint8Array([1, 2, 3])));
  await writer.add('db/000005.ldb', new zip.Uint8ArrayReader(new Uint8Array(ldb)));
  const mcworldPath = join(dir, 'bridge-fixture.mcworld');
  writeFileSync(mcworldPath, await writer.close());

  return { javaDir, mcaPath, mcworldPath };
}

test('missing logs keep both Java and Bedrock unverified and walkway unknown', () => {
  const res = compareJavaAndBedrockTowerBridge(
    buildSyntheticTowerBridgeFixture('java'),
    buildSyntheticTowerBridgeFixture('bedrock-122'),
  );
  assert.equal(res.schema, 2);
  assert.equal(res.inputKind, 'synthetic_fixture');
  assert.equal(res.readOnly, true);
  assert.equal(res.neverAutoMutateOriginal, true);
  assert.equal(res.java.frame.walkwayY, -22);
  assert.equal(res.java.frame.eastOffset, 4);
  assert.equal(res.bedrock122.frame.walkwayY, -17);
  assert.equal(res.bedrock122.frame.eastOffset, 6);
  assert.equal(res.java.assessment.modelStatus, 'unverified');
  assert.equal(res.java.assessment.placementSource, null);
  assert.equal(res.java.attribution.status, 'missing_log');
  assert.equal(res.java.effectiveLandmarkRestored, false);
  assert.equal(res.bedrock122.assessment.modelStatus, 'unverified');
  assert.equal(res.bedrock122.attribution.status, 'missing_log');
  assert.equal(res.java.walkwayInteriorStatus, 'unknown_requires_client_walkthrough');
  assert.equal(res.bedrock122.walkwayInteriorStatus, 'unknown_requires_client_walkthrough');
});

test('matches real Arnis building entry and 3DMR 122 log formats without claiming walkability', () => {
  const res = compareJavaAndBedrockTowerBridge(
    buildSyntheticTowerBridgeFixture('java'),
    buildSyntheticTowerBridgeFixture('bedrock-122'),
    {
      javaLog: '  Placed Tower Bridge (80430 blocks) from its building entry: fixture',
      bedrockLog: '    3DMR 122 — "Tower Bridge" by fixture (license 0)',
    },
  );
  assert.equal(res.java.assessment.placementSource, 'arnis_building_entry');
  assert.equal(res.java.assessment.entryBlocks, 80430);
  assert.equal(res.java.attribution.status, 'matched');
  assert.equal(res.java.attribution.matchedExpected, true);
  assert.equal(res.java.assessment.landmarkRestored, false);
  assert.equal(res.java.unverifiedComponents.length, 5);
  assert.equal(res.bedrock122.assessment.placementSource, '3dmr_122');
  assert.equal(res.bedrock122.attribution.status, 'matched');
  assert.equal(res.bedrock122.effectiveLandmarkRestored, false);
  assert.equal(res.bedrock122.unverifiedComponents.length, 5);
  assert.equal(res.java.walkwayInteriorStatus, 'unknown_requires_client_walkthrough');
  assert.equal(res.bedrock122.walkwayInteriorStatus, 'unknown_requires_client_walkthrough');
});

test('flags mismatched attribution and partial verified components honestly', () => {
  const allVerified = Object.fromEntries(TOWER_BRIDGE_SPEC.components.map((k) => [k, 'verified']));
  const mismatch = compareJavaAndBedrockTowerBridge(
    buildSyntheticTowerBridgeFixture('java'),
    buildSyntheticTowerBridgeFixture('bedrock-122'),
    {
      javaLog: '    3DMR 122 — "Tower Bridge" by fixture (license 0)',
      bedrockLog: '  Placed Tower Bridge (80430 blocks) from its building entry: fixture',
      javaVerifiedComponents: allVerified,
      bedrockVerifiedComponents: {
        twin_piers: 'verified',
        abutment_towers: 'verified',
        roadway_deck: 'verified',
      },
    },
  );
  assert.equal(mismatch.java.attribution.status, 'source_mismatch');
  assert.equal(mismatch.java.attribution.matchedExpected, false);
  assert.equal(mismatch.java.effectiveLandmarkRestored, false);
  assert.equal(mismatch.java.walkwayInteriorStatus, 'unknown_requires_client_walkthrough');
  assert.equal(mismatch.bedrock122.attribution.status, 'source_mismatch');
  assert.equal(mismatch.bedrock122.assessment.landmarkRestored, false);
  assert.deepEqual(mismatch.bedrock122.unverifiedComponents, [
    'high_walkways',
    'under_bridge_clearance',
  ]);
});

test('audit-worlds performs read-only Java and Bedrock verification without mutating source files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'owf-p1-19-rev2-'));
  try {
    const { javaDir, mcaPath, mcworldPath } = await createSyntheticWorldTargets(dir);
    const javaLogPath = join(dir, 'java.log');
    const bedrockLogPath = join(dir, 'bedrock.log');
    writeFileSync(
      javaLogPath,
      '  Placed Tower Bridge (80430 blocks) from its building entry: fixture\n',
    );
    writeFileSync(bedrockLogPath, '    3DMR 122 — "Tower Bridge" by fixture (license 0)\n');

    const mcaBefore = sha256(readFileSync(mcaPath));
    const mcworldBefore = sha256(readFileSync(mcworldPath));

    const report = await compareTowerBridgeTargets({
      javaDir,
      bedrockMcworld: mcworldPath,
      javaLogPath,
      bedrockLogPath,
    });
    assert.equal(report.inputKind, 'measured_world');
    assert.equal(report.java.readback.semanticReadback, true);
    assert.equal(report.java.readback.blockCount, 4096);
    assert.equal(report.java.attribution.status, 'matched');
    assert.equal(report.bedrock122.readback.semanticReadback, true);
    assert.equal(report.bedrock122.readback.blockCount, 4096);
    assert.equal(report.bedrock122.attribution.status, 'matched');
    assert.equal(report.java.walkwayInteriorStatus, 'unknown_requires_client_walkthrough');
    assert.equal(report.bedrock122.walkwayInteriorStatus, 'unknown_requires_client_walkthrough');

    const cliOut = JSON.parse(
      execFileSync(
        process.execPath,
        [
          CLI,
          'audit-worlds',
          '--java-dir',
          javaDir,
          '--bedrock-mcworld',
          mcworldPath,
          '--java-log',
          javaLogPath,
          '--bedrock-log',
          bedrockLogPath,
        ],
        { encoding: 'utf8' },
      ),
    );
    assert.equal(cliOut.inputKind, 'measured_world');
    assert.equal(cliOut.java.attribution.status, 'matched');
    assert.equal(cliOut.bedrock122.attribution.status, 'matched');

    assert.equal(sha256(readFileSync(mcaPath)), mcaBefore);
    assert.equal(sha256(readFileSync(mcworldPath)), mcworldBefore);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parses tools/arnis/runner.mjs JSON logs with BOM/CRLF and rejects incomplete, forged, or mismatched logs', () => {
  const javaRunnerJson =
    '\uFEFF' +
    JSON.stringify({
      ok: true,
      stage: 'completed',
      deterministicManifest: { format: 'java', outputDigest: 'digest-java-1' },
      verification: { format: 'java', outputDigest: 'digest-java-1' },
      process: {
        started: true,
        code: 0,
        timedOut: false,
        cancelled: false,
        stdout:
          '  Start\r\n  Placed Tower Bridge (80430 blocks) from its building entry: fixture\r\n',
        stderr: '',
      },
    });
  const bedrockRunnerJson =
    '\uFEFF' +
    JSON.stringify({
      ok: true,
      stage: 'completed',
      deterministicManifest: { format: 'bedrock', outputDigest: 'legacy-digest' },
      verification: {
        format: 'bedrock',
        sha256: 'bedrock-file-sha',
        outputDigest: 'legacy-digest',
      },
      process: {
        started: true,
        code: 0,
        timedOut: false,
        cancelled: false,
        stdout: '    3DMR 122 — "Tower Bridge" by fixture (license 0)\r\n',
        stderr: '',
      },
    });

  // Positive match: Java outputDigest matches; Bedrock fileSha256 matches even with cross-version outputDigest.
  const ok = compareJavaAndBedrockTowerBridge(
    buildSyntheticTowerBridgeFixture('java'),
    buildSyntheticTowerBridgeFixture('bedrock-122'),
    {
      javaLog: javaRunnerJson,
      javaReadback: { format: 'java', outputDigest: 'digest-java-1' },
      bedrockLog: bedrockRunnerJson,
      bedrockReadback: {
        format: 'bedrock',
        fileSha256: 'bedrock-file-sha',
        outputDigest: 'new-digest',
      },
    },
  );
  assert.equal(ok.java.attribution.status, 'matched');
  assert.equal(ok.java.attribution.logFormat, 'runner_json');
  assert.equal(ok.java.assessment.landmarkRestored, false);
  assert.equal(ok.java.walkwayInteriorStatus, 'unknown_requires_client_walkthrough');
  assert.equal(ok.bedrock122.attribution.status, 'matched');
  assert.equal(ok.bedrock122.attribution.logFormat, 'runner_json');
  assert.equal(ok.bedrock122.effectiveLandmarkRestored, false);
  assert.equal(ok.bedrock122.walkwayInteriorStatus, 'unknown_requires_client_walkthrough');

  // Platform swap / wrong owner -> source_mismatch.
  const swapped = compareJavaAndBedrockTowerBridge(
    buildSyntheticTowerBridgeFixture('java'),
    buildSyntheticTowerBridgeFixture('bedrock-122'),
    { javaLog: bedrockRunnerJson, bedrockLog: javaRunnerJson },
  );
  assert.equal(swapped.java.attribution.status, 'source_mismatch');
  assert.equal(swapped.bedrock122.attribution.status, 'source_mismatch');

  // Incomplete / failed / timed out / arbitrary JSON with fake landmarkReport -> unverified_source.
  const incomplete = JSON.stringify({
    ok: false,
    stage: 'process',
    process: {
      code: 1,
      timedOut: false,
      cancelled: false,
      stdout: 'Placed Tower Bridge (80430 blocks) from its building entry: fixture',
    },
  });
  const timedOut = JSON.stringify({
    ok: true,
    stage: 'completed',
    process: {
      code: 0,
      timedOut: true,
      cancelled: false,
      stdout: '3DMR 122 — "Tower Bridge" by fixture (license 0)',
    },
  });
  const arbitrary = JSON.stringify({
    landmarkReport: { placementSource: 'arnis_building_entry', landmarkRestored: true },
    notes: 'Placed Tower Bridge (80430 blocks) from its building entry: fixture',
  });
  const conflictPlatform = JSON.stringify({
    ok: true,
    stage: 'completed',
    deterministicManifest: { format: 'java' },
    verification: { format: 'bedrock' },
    process: {
      code: 0,
      timedOut: false,
      cancelled: false,
      stdout: 'Placed Tower Bridge (80430 blocks) from its building entry: fixture',
    },
  });
  const badRes = compareJavaAndBedrockTowerBridge(
    buildSyntheticTowerBridgeFixture('java'),
    buildSyntheticTowerBridgeFixture('bedrock-122'),
    { javaLog: incomplete, bedrockLog: timedOut },
  );
  assert.equal(badRes.java.attribution.status, 'unverified_source');
  assert.equal(badRes.bedrock122.attribution.status, 'unverified_source');

  const forgedRes = compareJavaAndBedrockTowerBridge(
    buildSyntheticTowerBridgeFixture('java'),
    buildSyntheticTowerBridgeFixture('bedrock-122'),
    { javaLog: arbitrary, bedrockLog: conflictPlatform },
  );
  assert.equal(forgedRes.java.attribution.status, 'unverified_source');
  assert.equal(forgedRes.bedrock122.attribution.status, 'source_mismatch');

  // Digest mismatch on Java outputDigest and Bedrock fileSha256.
  const badDigest = compareJavaAndBedrockTowerBridge(
    buildSyntheticTowerBridgeFixture('java'),
    buildSyntheticTowerBridgeFixture('bedrock-122'),
    {
      javaLog: javaRunnerJson,
      javaReadback: { format: 'java', outputDigest: 'digest-java-OTHER' },
      bedrockLog: bedrockRunnerJson,
      bedrockReadback: {
        format: 'bedrock',
        fileSha256: 'bedrock-file-OTHER',
        outputDigest: 'legacy-digest',
      },
    },
  );
  assert.equal(badDigest.java.attribution.status, 'unverified_source');
  assert.equal(badDigest.bedrock122.attribution.status, 'unverified_source');
});

test('bridge-inspector CLI outputs valid JSON and rejects unknown subcommands or missing flags', () => {
  const out = JSON.parse(
    execFileSync(process.execPath, [CLI, 'audit-fixtures'], { encoding: 'utf8' }),
  );
  assert.equal(out.schema, 2);
  assert.equal(out.inputKind, 'synthetic_fixture');
  assert.equal(out.readOnly, true);
  assert.throws(() => execFileSync(process.execPath, [CLI, 'bad'], { encoding: 'utf8' }));
  assert.throws(() => execFileSync(process.execPath, [CLI, 'audit-worlds'], { encoding: 'utf8' }));
});
