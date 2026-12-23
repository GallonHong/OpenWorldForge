// Automated tests for P1-14 tools/arnis (Node 24 node:test).
// Mock subprocess tests are explicitly separated from real Arnis binary execution.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync, deflateSync, deflateRawSync } from 'node:zlib';
import { decodeBedrockSubChunk, parseLevelDbTable } from './bedrock-db.mjs';
import { auditTowerBridgeProfiles } from './bridge-audit.mjs';
import {
  columnIndex,
  CONTRACT_SAMPLE,
  extractTerrainColumnsFromBlocks,
  validateTerrainColumns,
} from './columns.mjs';
import { diffBlockSnapshots, sanitizeManifest } from './diff.mjs';
import { createPlan, executePlan } from './runner.mjs';
import { buildSyntheticRiverSample, buildTowerBridgeOfflineSample } from './sample.mjs';
import { assessTowerBridge, TOWER_BRIDGE_SPEC } from './upstream.mjs';
import {
  assertSafeOutputPath,
  assertSafeWorldName,
  inspectOsmFile,
  parseBbox,
  parseStrictArgs,
  sha256Hex,
  validateBudget,
  validateGroundLevel,
} from './validate.mjs';
import { verifyBedrockWorld, verifyJavaWorld } from './verify.mjs';

const NBTIFY_ENTRY = new URL(
  '../../packages/client/node_modules/nbtify/dist/index.js',
  import.meta.url,
);
const ZIPJS_ENTRY = new URL(
  '../../packages/client/node_modules/@zip.js/zip.js/index.js',
  import.meta.url,
);

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'owf-arnis-test-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

test('bbox parsing enforces Arnis min_lat,min_lng,max_lat,max_lng order and rejects bad input', () => {
  const b = parseBbox('51.50435,-0.07725,51.50675,-0.07345');
  assert.equal(b.order, 'min_lat,min_lng,max_lat,max_lng');
  assert.equal(b.minLat, 51.50435);
  assert.equal(b.maxLng, -0.07345);

  assert.throws(() => parseBbox('51.5,0,51.6')); // wrong arity
  assert.throws(() => parseBbox('51.6,0,51.5,1')); // inverted lat
  assert.throws(() => parseBbox('0,2,1,1')); // inverted lon
  assert.throws(() => parseBbox('NaN,0,1,1')); // non-numeric
  assert.throws(() => parseBbox('0,0,90,1')); // beyond mercator lat
  assert.throws(() => parseBbox('0,-181,1,1')); // beyond lon
});

test('budget, ground level, strict args, path traversal and player saves protection', async () => {
  const small = parseBbox('0,0,0.001,0.0012');
  const ok = validateBudget(small, 1);
  assert.ok(ok.widthM > 100 && ok.heightM > 100);

  const huge = parseBbox('0,0,0.1,0.1');
  assert.throws(() => validateBudget(huge, 1), /范围过大/);
  assert.throws(() => validateBudget(small, 99), /scale/);
  assert.throws(() => validateGroundLevel(1.5), /整数/);
  assert.throws(() => validateGroundLevel(-200), /groundLevel/);

  assert.throws(
    () => parseStrictArgs(['--evil-flag'], { '--bbox': { key: 'bbox', type: 'string' } }),
    /未知参数/,
  );
  assert.throws(() => assertSafeOutputPath('../escape'), /路径穿越/);
  assert.throws(
    () => assertSafeOutputPath('/Users/test/.minecraft/saves/MyWorld'),
    /玩家 Minecraft 存档/,
  );
  assert.throws(
    () => assertSafeOutputPath('/Users/test/Library/Application Support/minecraft/saves/W'),
    /玩家 Minecraft 存档/,
  );
  assert.throws(
    () => assertSafeOutputPath('/tmp/com.mojang/minecraftWorlds/abc'),
    /玩家 Minecraft 存档/,
  );
  assert.throws(() => assertSafeWorldName('../bad'), /非法路径字符/);
  assert.throws(() => assertSafeWorldName('a/b'), /非法路径字符/);

  await withTempDir(async (dir) => {
    const existing = join(dir, 'existing');
    mkdirSync(existing);
    writeFileSync(join(existing, 'keep.txt'), 'do-not-overwrite');
    assert.throws(() => assertSafeOutputPath(existing), /拒绝覆盖/);
  });
});

test('synthetic river crossing OSM XML and Overpass JSON samples are deterministic', async () => {
  const xml1 = buildSyntheticRiverSample('osm');
  const xml2 = buildSyntheticRiverSample('osm');
  assert.equal(xml1.content, xml2.content);
  assert.equal(sha256Hex(xml1.content), sha256Hex(xml2.content));

  const json1 = buildSyntheticRiverSample('json');
  const json2 = buildSyntheticRiverSample('json');
  assert.equal(json1.content, json2.content);

  await withTempDir(async (dir) => {
    const xmlPath = join(dir, 'river.osm');
    const jsonPath = join(dir, 'river.json');
    writeFileSync(xmlPath, xml1.content);
    writeFileSync(jsonPath, json1.content);

    const xi = inspectOsmFile(xmlPath);
    const ji = inspectOsmFile(jsonPath);
    assert.equal(xi.kind, 'osm-xml');
    assert.equal(ji.kind, 'overpass-json');
    assert.ok(
      xi.stats.water >= 1 &&
        xi.stats.bridges >= 1 &&
        xi.stats.roads >= 2 &&
        xi.stats.buildings >= 2,
    );
    assert.deepEqual(xi.stats, ji.stats);
  });
});

test('P1-14 v1 3x2 negative-origin contract validates and rejects illegal water/overflow', () => {
  const summary = validateTerrainColumns(CONTRACT_SAMPLE);
  assert.equal(summary.ok, true);
  assert.equal(summary.count, 6);
  assert.equal(summary.unknownGroundCount, 1);
  assert.equal(summary.waterColumns, 2);
  // World [-16, 0] -> index 4: ground=0, water=1
  assert.equal(columnIndex(-16, 0, CONTRACT_SAMPLE.origin, CONTRACT_SAMPLE.size), 4);
  assert.equal(CONTRACT_SAMPLE.ground[4], 0);
  assert.equal(CONTRACT_SAMPLE.water[4], 1);

  assert.throws(
    () => validateTerrainColumns({ ...CONTRACT_SAMPLE, origin: [2147483647, 0] }),
    /溢出 i32/,
  );
  assert.throws(
    () => validateTerrainColumns({ ...CONTRACT_SAMPLE, water: [null, null, 1, 0, 1, null] }),
    /未知地面列/,
  );
  assert.throws(
    () => validateTerrainColumns({ ...CONTRACT_SAMPLE, water: [3, null, null, 0, 1, null] }),
    /严格高于/,
  );
  assert.throws(() => validateTerrainColumns({ ...CONTRACT_SAMPLE, size: [0, 2] }), /1\.\.512/);
});

test('block-to-column extraction ignores bridge decks/roofs and flags missing riverbed', () => {
  const blocks = [
    // [-17, -1]: contiguous ground up to y=3
    [-17, 2, -1, 'minecraft:dirt'],
    [-17, 3, -1, 'minecraft:grass_block'],
    // [-16, -1]: ground y=2 plus floating bridge deck at y=8
    [-16, 2, -1, 'minecraft:stone'],
    [-16, 8, -1, 'minecraft:stone_bricks'],
    // [-15, -1]: roof/structure only (no natural ground)
    [-15, 10, -1, 'minecraft:oak_planks'],
    // [-17, 0]: water at y=0 directly above riverbed y=-1
    [-17, -1, 0, 'minecraft:sand'],
    [-17, 0, 0, 'minecraft:water'],
    // [-16, 0]: water y=0..1 directly above riverbed y=-1, plus bridge deck above
    [-16, -1, 0, 'minecraft:gravel'],
    [-16, 0, 0, 'minecraft:water'],
    [-16, 1, 0, 'minecraft:water'],
    [-16, 7, 0, 'minecraft:stone_bricks'],
    // [-15, 0]: surface water only without riverbed underneath
    [-15, 1, 0, 'minecraft:water'],
  ];
  const { columns, meta } = extractTerrainColumnsFromBlocks(blocks, [-17, -1], [3, 2]);
  assert.deepEqual(columns.ground, [3, 2, null, -1, -1, null]);
  assert.deepEqual(columns.water, [null, null, null, 0, 1, null]);
  assert.equal(meta.missingRiverbedCount, 1);
  assert.equal(meta.structureOnlyCount, 1);
  assert.equal(meta.bridgeDeckIgnored, 2);
});

test('Tower Bridge plan checks 1m and 768m budgets and never fakes missing 3DMR 122', async () => {
  const sample = buildTowerBridgeOfflineSample('osm');
  await withTempDir(async (dir) => {
    const file = join(dir, 'tower-bridge.osm');
    writeFileSync(file, sample.content);
    const smallPlan = createPlan({
      inputFile: file,
      preset: 'tower-bridge',
      offline: true,
      use3d: false,
      worldName: '塔桥 小样本',
    });
    assert.equal(smallPlan.execute, false);
    assert.equal(smallPlan.landmarkReport.landmarkRestored, false);
    assert.equal(smallPlan.landmarkReport.modelId, 122);
    assert.equal(smallPlan.landmarkReport.components.length, 5);
    assert.ok(smallPlan.input.stats.wikidata.includes('Q83125'));
    assert.ok(smallPlan.input.stats.threeDmrIds.includes('122'));

    const entry = assessTowerBridge({
      use3d: true,
      placementLog: '  Placed Tower Bridge (80430 blocks) from its building entry: example',
    });
    assert.equal(entry.placementSource, 'arnis_building_entry');
    assert.equal(entry.entryBlocks, 80430);
    assert.equal(entry.landmarkRestored, false);
    assert.equal(
      assessTowerBridge({ use3d: true, placementLog: 'Fetching 1 3DMR model...' }).placementSource,
      null,
    );
    assert.equal(
      assessTowerBridge({
        use3d: true,
        placementLog: '    3DMR 122 — "Tower Bridge" by fixture (license 0)',
      }).placementSource,
      '3dmr_122',
    );
    const pending = assessTowerBridge({ use3d: true, hasModel122: true });
    assert.equal(pending.landmarkRestored, false);
    assert.equal(assessTowerBridge().modelStatus, 'unverified');
    assert.equal(
      assessTowerBridge({
        use3d: true,
        hasModel122: true,
        verifiedComponents: Object.fromEntries(
          TOWER_BRIDGE_SPEC.components.map((k) => [k, 'verified']),
        ),
      }).landmarkRestored,
      true,
    );
    const b768 = TOWER_BRIDGE_SPEC.eval768Bbox;
    const largePlan = createPlan({
      bbox: `${b768.minLat},${b768.minLng},${b768.maxLat},${b768.maxLng}`,
      preset: 'tower-bridge',
      scale: 1,
      offline: true,
      use3d: false,
    });
    assert.ok(
      largePlan.deterministicSpec.budget.widthM > 700 &&
        largePlan.deterministicSpec.budget.heightM > 700,
    );
    assert.equal(
      assessTowerBridge({ use3d: true, hasModel122: false }).modelStatus,
      'skipped_missing_3dmr_122',
    );
  });
});

test('mock subprocess runner: requires --execute, handles spaces/Chinese, failure, timeout, cancel', async () => {
  await withTempDir(async (dir) => {
    const sample = buildSyntheticRiverSample('osm');
    const osmFile = join(dir, '离线 样本.osm');
    writeFileSync(osmFile, sample.content);

    const outDir = join(dir, '输出 目录');
    const plan = createPlan({
      inputFile: osmFile,
      outputDir: outDir,
      worldName: '测试 世界',
      offline: true,
      use3d: false,
      timeoutMs: 1500,
    });

    // Must refuse implicit execution.
    await assert.rejects(() => executePlan(plan, { bin: 'echo', execute: false }), /拒绝隐式执行/);

    // Run a local Node fixture with the actual CLI arguments, without a shell on either OS.
    const fixture = join(dir, '模拟 工具.mjs');
    const argLog = join(dir, 'argv.txt');
    writeFileSync(
      fixture,
      `
      import {mkdirSync, writeFileSync} from 'node:fs';
      import {join} from 'node:path';
      const [mode,log,...args]=process.argv.slice(2);
      if(mode==='fail') process.exit(1);
      if(mode==='slow') setTimeout(()=>{},10000);
      else {
        writeFileSync(log, JSON.stringify(args));
        const out=join(args[args.indexOf('--output-dir')+1],'Arnis World');
        mkdirSync(out,{recursive:true});
        writeFileSync(join(out,'level.dat'),'');
      }
    `,
    );
    const runMock = (mode, options = {}) =>
      executePlan(
        { ...plan, argv: [fixture, mode, argLog, ...plan.argv] },
        { bin: process.execPath, execute: true, skipProbe: true, ...options },
      );
    const badBin = await runMock('fail', { bin: 'invalid\0name' });
    assert.equal(badBin.evidence.cli_started, false);
    assert.ok(badBin.process.spawnError);
    const early = await runMock('slow', { signal: AbortSignal.abort(), skipProbe: false });
    assert.equal(early.probe.available, false);
    assert.equal(early.evidence.cli_started, false);
    assert.equal(early.process.cancelled, true);
    const failRes = await runMock('fail');
    assert.equal(failRes.ok, false);
    assert.equal(failRes.evidence.cli_started, true);
    assert.equal(failRes.process.code, 1);
    assert.equal(failRes.evidence.files_found, false);
    assert.equal(existsSync(outDir), false);

    const slowRes = await runMock('slow');
    assert.equal(slowRes.ok, false);
    assert.equal(slowRes.process.timedOut, true);
    assert.equal(existsSync(outDir), false);

    const cancelRes = await runMock('slow', { signal: AbortSignal.timeout(120) });
    assert.equal(cancelRes.ok, false);
    assert.equal(cancelRes.process.cancelled, true);
    assert.equal(existsSync(outDir), false);

    const invalid = await runMock('ok');
    assert.equal(invalid.ok, false);
    assert.equal(invalid.stage, 'verification');
    assert.equal(existsSync(outDir), false);
    const mockRes = await runMock('ok', { verify: false });
    assert.equal(mockRes.ok, true);
    assert.equal(mockRes.evidence.files_found, true);
    await assert.rejects(() => runMock('ok'), /拒绝覆盖/);
    assert.ok(existsSync(join(outDir, 'Arnis World', 'level.dat')));
    const logged = JSON.parse(readFileSync(argLog, 'utf8'));
    assert.ok(logged.includes(osmFile), 'path with Chinese/spaces stayed a single argv element');
    assert.ok(
      logged.includes('--christmas') && logged.includes('off'),
      'offline mode disables seasonal decorations',
    );
    assert.ok(
      !logged.includes('--world-name'),
      '--world-name omitted unless --one-world is enabled',
    );
  });
});

test('semantic readback decodes synthetic Java .mca world and Bedrock .mcworld', async () => {
  const nbt = await import(NBTIFY_ENTRY.href);
  const zip = await import(ZIPJS_ENTRY.href);

  await withTempDir(async (dir) => {
    // 1. Build synthetic Java world (level.dat + region/r.0.0.mca with 1 chunk)
    const javaDir = join(dir, 'java-world');
    mkdirSync(join(javaDir, 'region'), { recursive: true });
    const levelBytes = await nbt.write(
      {
        Data: {
          LevelName: 'SyntheticRiver',
          DataVersion: new nbt.Int32(4189),
          SpawnX: new nbt.Int32(0),
          SpawnY: new nbt.Int32(1),
          SpawnZ: new nbt.Int32(0),
        },
      },
      { endian: 'big', compression: null, bedrockLevel: false },
    );
    writeFileSync(join(javaDir, 'level.dat'), gzipSync(levelBytes));

    // Pack 4096 blocks: y=0 stone, y=1 water on (0,0), rest air (4 bits/entry, 16 per long -> 256 longs).
    const longs = new BigInt64Array(256);
    for (let i = 0; i < 4096; i++) {
      const y = (i >> 8) & 15;
      const x = i & 15;
      const z = (i >> 4) & 15;
      let pal = 0n;
      if (y === 0)
        pal = 1n; // stone
      else if (y === 1 && x === 0 && z === 0) pal = 2n; // water
      const wIdx = Math.floor(i / 16);
      const shift = BigInt((i % 16) * 4);
      longs[wIdx] = BigInt.asIntN(64, BigInt.asUintN(64, longs[wIdx]) | (pal << shift));
    }
    const chunkBytes = await nbt.write(
      {
        xPos: new nbt.Int32(0),
        zPos: new nbt.Int32(0),
        sections: [
          {
            Y: new nbt.Int8(0),
            block_states: {
              palette: [
                { Name: 'minecraft:air' },
                { Name: 'minecraft:stone' },
                { Name: 'minecraft:water' },
              ],
              data: longs,
            },
          },
        ],
      },
      { endian: 'big', compression: null, bedrockLevel: false },
    );
    const compressed = deflateSync(chunkBytes);
    const sectorCount = Math.ceil((compressed.byteLength + 5) / 4096);
    const mca = Buffer.alloc((2 + sectorCount) * 4096);
    mca.writeUInt32BE((2 << 8) | sectorCount, 0); // slot 0 -> sector 2
    mca.writeUInt32BE(compressed.byteLength + 1, 8192);
    mca[8196] = 2; // zlib
    compressed.copy(mca, 8197);
    writeFileSync(join(javaDir, 'region', 'r.0.0.mca'), mca);

    const jv = await verifyJavaWorld(javaDir, {
      cliStarted: true,
      extractColumns: true,
      columnOrigin: [0, 0],
      columnSize: [2, 2],
    });
    assert.equal(jv.ok, true);
    assert.equal(jv.evidence.semantic_readback, true);
    assert.equal(jv.totals.chunks, 1);
    assert.equal(jv.totals.nonAirBlocks, 257);
    assert.equal(jv.features.water, 1);
    const digestOnly = await verifyJavaWorld(javaDir, { canonicalDigest: true });
    assert.equal(digestOnly.canonicalDigest, jv.canonicalDigest);
    assert.equal(digestOnly.collectedBlocks, undefined);
    assert.deepEqual(jv.columnSample.columns.ground, [0, 0, 0, 0]);
    assert.deepEqual(jv.columnSample.columns.water, [1, null, null, null]);

    // Exercise more than 130k non-air cells in one region without spreading an array into a call.
    const dense = await nbt.write(
      {
        xPos: new nbt.Int32(0),
        zPos: new nbt.Int32(0),
        sections: Array.from({ length: 36 }, (_, i) => ({
          Y: new nbt.Int8(i - 4),
          block_states: { palette: [{ Name: 'minecraft:stone' }] },
        })),
      },
      { endian: 'big', compression: null, bedrockLevel: false },
    );
    const zipped = deflateSync(dense);
    assert.ok(zipped.length + 5 <= 4096);
    const region = Buffer.alloc(12288);
    region.writeUInt32BE(513, 0);
    region.writeUInt32BE(zipped.length + 1, 8192);
    region[8196] = 2;
    zipped.copy(region, 8197);
    writeFileSync(join(javaDir, 'region', 'r.0.0.mca'), region);
    const large = await verifyJavaWorld(javaDir, { extractColumns: true });
    assert.equal(large.totals.nonAirBlocks, 36 * 4096);
    assert.equal(large.columnSample.columns.ground[0], 511);

    // 2. Build synthetic Bedrock .mcworld archive
    const bedrockPayload = await nbt.write(
      {
        LevelName: 'SyntheticBedrock',
        StorageVersion: new nbt.Int32(10),
        SpawnX: new nbt.Int32(4),
        SpawnY: new nbt.Int32(64),
        SpawnZ: new nbt.Int32(-2),
      },
      { endian: 'little', compression: null, bedrockLevel: false },
    );
    const header = Buffer.alloc(8);
    header.writeUInt32LE(10, 0);
    header.writeUInt32LE(bedrockPayload.byteLength, 4);
    const levelDat = Buffer.concat([header, Buffer.from(bedrockPayload)]);

    const writer = new zip.ZipWriter(new zip.Uint8ArrayWriter());
    await writer.add('levelname.txt', new zip.TextReader('SyntheticBedrock'));
    await writer.add('level.dat', new zip.Uint8ArrayReader(new Uint8Array(levelDat)));
    await writer.add('db/CURRENT', new zip.TextReader('MANIFEST-000001\n'));
    await writer.add('db/MANIFEST-000001', new zip.Uint8ArrayReader(new Uint8Array([1, 2, 3])));
    await writer.add('db/000005.ldb', new zip.Uint8ArrayReader(new Uint8Array([4, 5, 6])));
    const mcworldBytes = await writer.close();
    const mcworldPath = join(dir, 'sample.mcworld');
    writeFileSync(mcworldPath, mcworldBytes);

    const bv = await verifyBedrockWorld(mcworldPath, { cliStarted: true });
    assert.equal(bv.ok, false, 'dummy truncated .ldb must not pass full block readback');
    assert.equal(bv.evidence.metadata_readable, true);
    assert.equal(bv.evidence.blocks_readable, false);
    assert.equal(bv.evidence.semantic_readback, false);
    assert.equal(bv.levelNameTxt, 'SyntheticBedrock');
    assert.equal(bv.levelDat.levelName, 'SyntheticBedrock');
    assert.deepEqual(bv.levelDat.spawn, [4, 64, -2]);
    assert.equal(bv.subchunkDecoded, false);
    assert.match(bv.dbDecodeError, /截断/);
  });
});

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

function buildSingleBlockSstable(entries, compressionType = 4) {
  const encodeBlock = (kvs) => {
    const parts = [];
    for (const { key, value } of kvs) {
      parts.push(encodeVarint(0), encodeVarint(key.length), encodeVarint(value.length), key, value);
    }
    const restarts = Buffer.alloc(8); // restart[0]=0, numRestarts=1
    restarts.writeUInt32LE(0, 0);
    restarts.writeUInt32LE(1, 4);
    parts.push(restarts);
    return Buffer.concat(parts);
  };
  const wrapBlock = (plain, type) => {
    const body =
      type === 0
        ? plain
        : type === 2
          ? deflateSync(plain)
          : type === 4
            ? deflateRawSync(plain)
            : plain;
    const trailer = Buffer.alloc(5);
    trailer[0] = type;
    return Buffer.concat([body, trailer]);
  };
  const dataRaw = encodeBlock(entries);
  const dataWrapped = wrapBlock(dataRaw, compressionType);
  const dataHandle = Buffer.concat([encodeVarint(0), encodeVarint(dataWrapped.length - 5)]);
  const indexRaw = encodeBlock([{ key: Buffer.from('z'), value: dataHandle }]);
  const indexWrapped = wrapBlock(indexRaw, 0);
  const indexOffset = dataWrapped.length;
  const metaHandle = Buffer.concat([
    encodeVarint(indexOffset + indexWrapped.length),
    encodeVarint(0),
  ]);
  const indexHandle = Buffer.concat([
    encodeVarint(indexOffset),
    encodeVarint(indexWrapped.length - 5),
  ]);
  const footer = Buffer.alloc(48);
  metaHandle.copy(footer, 0);
  indexHandle.copy(footer, metaHandle.length);
  footer.writeBigUInt64LE(0xdb4775248b80fb57n, 40);
  return Buffer.concat([dataWrapped, indexWrapped, footer]);
}

function buildInternalKey(userKey, seq = 1n, valueType = 1) {
  const trailer = Buffer.alloc(8);
  trailer.writeBigUInt64LE((seq << 8n) | BigInt(valueType), 0);
  return Buffer.concat([userKey, trailer]);
}

test('Bedrock SubChunk v9 negative-Y dual-layer decoding and corrupt input rejections', async () => {
  const nbt = await import(NBTIFY_ENTRY.href);
  const zip = await import(ZIPJS_ENTRY.href);

  // Build SubChunk v9 at (-1, -4, -1) with 2 layers:
  // layer 0: air(0), oak_stairs[weirdo_direction=2](1), stone(2) — 2 bits/block (16/word -> 256 words)
  // layer 1: air(0), water[liquid_depth=0](1) — 1 bit/block (32/word -> 128 words)
  const airNbt = Buffer.from(
    await nbt.write(
      { name: 'minecraft:air', states: {}, version: new nbt.Int32(18168865) },
      { endian: 'little', compression: null, bedrockLevel: false },
    ),
  );
  const stairsNbt = Buffer.from(
    await nbt.write(
      {
        name: 'minecraft:oak_stairs',
        states: { weirdo_direction: new nbt.Int32(2) },
        version: new nbt.Int32(18168865),
      },
      { endian: 'little', compression: null, bedrockLevel: false },
    ),
  );
  const stoneNbt = Buffer.from(
    await nbt.write(
      { name: 'minecraft:stone', states: {}, version: new nbt.Int32(18168865) },
      { endian: 'little', compression: null, bedrockLevel: false },
    ),
  );
  const waterNbt = Buffer.from(
    await nbt.write(
      {
        name: 'minecraft:water',
        states: { liquid_depth: new nbt.Int32(0) },
        version: new nbt.Int32(18168865),
      },
      { endian: 'little', compression: null, bedrockLevel: false },
    ),
  );

  // Layer 0 words: place stairs at (x=1, z=2, y=3) -> bedrockIdx = 1*256 + 2*16 + 3 = 291; stone at (0,0,0) -> 0
  const l0Words = Buffer.alloc(256 * 4);
  const set2 = (idx, val) => {
    const w = Math.floor(idx / 16);
    const shift = (idx % 16) * 2;
    l0Words.writeUInt32LE((l0Words.readUInt32LE(w * 4) | (val << shift)) >>> 0, w * 4);
  };
  set2(0, 2);
  set2(291, 1);
  const l0Count = Buffer.alloc(4);
  l0Count.writeUInt32LE(3, 0);

  // Layer 1 words: waterlogged at (1,2,3) -> 291
  const l1Words = Buffer.alloc(128 * 4);
  {
    const w = Math.floor(291 / 32);
    const shift = 291 % 32;
    l1Words.writeUInt32LE((l1Words.readUInt32LE(w * 4) | (1 << shift)) >>> 0, w * 4);
  }
  const l1Count = Buffer.alloc(4);
  l1Count.writeUInt32LE(2, 0);

  const subchunk = Buffer.concat([
    Buffer.from([9, 2, -4 & 0xff]),
    Buffer.from([2 << 1]),
    l0Words,
    l0Count,
    airNbt,
    stairsNbt,
    stoneNbt,
    Buffer.from([1 << 1]),
    l1Words,
    l1Count,
    airNbt,
    waterNbt,
  ]);

  const key = Buffer.alloc(10);
  key.writeInt32LE(-1, 0);
  key.writeInt32LE(-1, 4);
  key[8] = 47;
  key.writeInt8(-4, 9);
  const ldb = buildSingleBlockSstable([{ key: buildInternalKey(key), value: subchunk }], 4);

  // Unsupported compression type (Snappy=1) must fail loudly.
  const snappyLdb = buildSingleBlockSstable([{ key: buildInternalKey(key), value: subchunk }], 1);
  assert.throws(() => parseLevelDbTable(snappyLdb), /不支持的 LevelDB 块压缩类型/);

  // Corrupted/truncated SubChunk and runtime palette flag must reject.
  await assert.rejects(
    () => decodeBedrockSubChunk(Buffer.from([9]), { chunkX: 0, chunkZ: 0, sectionY: 0 }, nbt),
    /截断/,
  );
  await assert.rejects(
    () =>
      decodeBedrockSubChunk(Buffer.from([9, 1, 0, 1]), { chunkX: 0, chunkZ: 0, sectionY: 0 }, nbt),
    /运行时 ID/,
  );

  await withTempDir(async (dir) => {
    const payload = Buffer.from(
      await nbt.write(
        { LevelName: 'NegYWorld', StorageVersion: new nbt.Int32(10) },
        { endian: 'little', compression: null, bedrockLevel: false },
      ),
    );
    const hdr = Buffer.alloc(8);
    hdr.writeUInt32LE(10, 0);
    hdr.writeUInt32LE(payload.length, 4);

    const w = new zip.ZipWriter(new zip.Uint8ArrayWriter());
    await w.add('levelname.txt', new zip.TextReader('NegYWorld'));
    await w.add('level.dat', new zip.Uint8ArrayReader(Buffer.concat([hdr, payload])));
    await w.add('db/CURRENT', new zip.TextReader('MANIFEST-000001\n'));
    await w.add('db/000001.ldb', new zip.Uint8ArrayReader(ldb));
    const goodPath = join(dir, 'neg-y.mcworld');
    writeFileSync(goodPath, await w.close());

    const res = await verifyBedrockWorld(goodPath, { collectBlocks: true, canonicalDigest: true });
    assert.equal(res.ok, true);
    assert.equal(res.evidence.metadata_readable, true);
    assert.equal(res.evidence.blocks_readable, true);
    assert.equal(res.subchunkDecoded, true);
    assert.equal(res.totals.signedMinY, -64);
    assert.equal(res.totals.nonAirBlocks, 2);
    assert.equal(res.totals.extraLayerBlocks, 1);
    const stairs = res.blocks.find((b) => b.id === 'minecraft:oak_stairs');
    assert.deepEqual(
      [stairs.x, stairs.y, stairs.z, stairs.states.weirdo_direction],
      [-15, -61, -14, 2],
    );
    const water = res.blocks.find((b) => b.layer === 1);
    assert.deepEqual([water.x, water.y, water.z, water.id], [-15, -61, -14, 'minecraft:water']);

    // Corrupt ZIP
    const badZip = join(dir, 'corrupt.mcworld');
    writeFileSync(badZip, Buffer.from('not-a-zip'));
    assert.equal((await verifyBedrockWorld(badZip)).ok, false);

    // Missing db/
    const noDb = new zip.ZipWriter(new zip.Uint8ArrayWriter());
    await noDb.add('levelname.txt', new zip.TextReader('NoDb'));
    await noDb.add('level.dat', new zip.Uint8ArrayReader(Buffer.concat([hdr, payload])));
    const noDbPath = join(dir, 'nodb.mcworld');
    writeFileSync(noDbPath, await noDb.close());
    const noDbRes = await verifyBedrockWorld(noDbPath);
    assert.equal(noDbRes.ok, false);
    assert.match(noDbRes.dbDecodeError, /CURRENT/);

    // Zip-slip traversal
    const slip = new zip.ZipWriter(new zip.Uint8ArrayWriter());
    await slip.add('../evil.txt', new zip.TextReader('bad'));
    const slipPath = join(dir, 'slip.mcworld');
    writeFileSync(slipPath, await slip.close());
    assert.match((await verifyBedrockWorld(slipPath)).error, /路径穿越|Unsafe filename/);

    // Expanded size budget exceeded
    const tightRes = await verifyBedrockWorld(goodPath, { limits: { maxTotalExpandedBytes: 16 } });
    assert.equal(tightRes.ok, false);
    assert.match(tightRes.error, /预算/);
  });
});

test('diff.mjs distinguishes swap, state diff, timestamp-only, upstream change and strips local paths', () => {
  const swapA = [
    [0, 0, 0, 'minecraft:stone', {}],
    [1, 0, 0, 'minecraft:glass', {}],
  ];
  const swapB = [
    [0, 0, 0, 'minecraft:glass', {}],
    [1, 0, 0, 'minecraft:stone', {}],
  ];
  assert.equal(diffBlockSnapshots(swapA, swapB).classification, 'same_count_swap');

  const stA = [[0, 0, 0, 'minecraft:oak_stairs', { facing: 'north' }]];
  const stB = [[0, 0, 0, 'minecraft:oak_stairs', { facing: 'east' }]];
  assert.equal(diffBlockSnapshots(stA, stB).classification, 'state_diff');

  assert.equal(
    diffBlockSnapshots(stA, stA, { timestamp: 't1' }, { timestamp: 't2' }).classification,
    'timestamp_only',
  );
  assert.equal(
    diffBlockSnapshots(stA, stB, { inputSha256: 'a' }, { inputSha256: 'b' }).classification,
    'upstream_input_diff',
  );

  assert.equal(
    diffBlockSnapshots(
      stA,
      stA,
      { timestamp: 'a', projection: 'local' },
      { timestamp: 'b', projection: 'other' },
    ).classification,
    'upstream_input_diff',
  );
  assert.equal(
    diffBlockSnapshots(
      [[1, 2, 3, 'minecraft:test', { v: 1 }]],
      [[1, 2, 3, 'minecraft:test', { v: '1' }]],
    ).classification,
    'state_diff',
  );
  const sanitized = sanitizeManifest({
    finalArtifactPath: '/Users/alice/tmp/out/world',
    note: 'win C:\\Users\\bob\\world',
  });
  assert.ok(!JSON.stringify(sanitized).includes('alice'));
  assert.ok(!JSON.stringify(sanitized).includes('bob'));
});

test('bridge-audit.mjs detects intrusive gray paving under bridge and respects protected boxes', () => {
  const blocks = [];
  // River plane at y=-62 across a small patch around (220, 229) (axial=6, lat=0)
  for (let x = 200; x <= 245; x++) {
    for (let z = 200; z <= 250; z++) {
      blocks.push([x, -62, z, 'minecraft:water']);
    }
  }
  // Intrusive gray paving at (220, -62, 230) surrounded by water (eligible candidate)
  const replaceIdx = blocks.findIndex(([x, , z]) => x === 220 && z === 230);
  if (replaceIdx >= 0) blocks[replaceIdx] = [220, -62, 230, 'minecraft:light_gray_concrete'];
  // Protected gray paving at (221, -62, 230)
  const protIdx = blocks.findIndex(([x, , z]) => x === 221 && z === 230);
  if (protIdx >= 0) blocks[protIdx] = [221, -62, 230, 'minecraft:light_gray_concrete'];

  const report = auditTowerBridgeProfiles(blocks, {
    protectedBoxes: [{ min: [221, -62, 230], max: [221, -62, 230] }],
  });
  assert.ok(report.transverseSummary.waterCount > 20);
  assert.ok(report.pavingIntrusions.length >= 1);
  assert.ok(report.repairCandidatePlan.cancellable);
  assert.ok(
    !report.repairCandidatePlan.operations.some((op) => op.min[0] === 221 && op.min[2] === 230),
  );
});

test('Tower Bridge sampling separates the two profiles and reports blocked headroom', () => {
  const blocks = [
    { x: 228, y: -17, z: 226, layer: 0, id: 'minecraft:light_blue_concrete' },
    { x: 228, y: -16, z: 226, layer: 0, id: 'minecraft:light_blue_concrete' },
    { x: 215, y: -17, z: 221, layer: 0, id: 'minecraft:stone' },
    { x: 215, y: -16, z: 221, layer: 1, id: 'minecraft:water' },
  ];
  const report = auditTowerBridgeProfiles(blocks, { profile: 'bedrock-122', axialHalf: 0 });
  assert.equal(report.axialProfile.eastWalkway.solid, 1);
  assert.equal(report.axialProfile.eastWalkway.twoAirAbove, 0);
  assert.deepEqual(report.surfaceSamples.eastWalkway.heights, { '-16': 1 });
  assert.deepEqual(report.surfaceSamples.deck.missing, [[222, -52, 224]]);
  assert.equal(report.axialProfile.westWalkway.twoAirAbove, 1);
  assert.equal(
    auditTowerBridgeProfiles(blocks, { axialHalf: 0 }).axialProfile.eastWalkway.solid,
    0,
  );
});
