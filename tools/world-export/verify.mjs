// Explicit offline W09 probe. This script owns all input and output directories.
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { writeBedrockExportFixture } from '../../tests/world-export-fixtures.ts';
import {
  ZipReader,
  Uint8ArrayReader,
  Uint8ArrayWriter,
} from '../../packages/client/node_modules/@zip.js/zip.js/lib/zip-core-native.js';
import * as nbtify from '../../packages/client/node_modules/nbtify/dist/index.js';
import {
  parseLevelDbLog,
  resolveLatestRecords,
  parseSubChunkKey,
  decodeBedrockSubChunk,
} from '../arnis/bedrock-db.mjs';

const dir = await mkdtemp(join(tmpdir(), 'owf-w09-probe-'));
try {
  const source = join(dir, 'source');
  await writeBedrockExportFixture(source);
  const command = spawnSync(
    'cargo',
    [
      'test',
      '--locked',
      '--offline',
      '-p',
      'owf-session',
      '--test',
      'world_export',
      'generated_bedrock_bridge',
      '--',
      '--exact',
      '--ignored',
    ],
    {
      cwd: fileURLToPath(new URL('../../', import.meta.url)),
      env: { ...process.env, OWF_W09_FIXTURE: dir },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 180000,
    },
  );
  if (command.status !== 0) throw command.error ?? Error(command.stdout + command.stderr);
  const exports = await readdir(join(dir, 'output'));
  assert.equal(exports.length, 1);
  const bytes = await readFile(join(dir, 'output', exports[0], 'copy.mcworld'));
  const archive = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  const unpacked = new Map();
  try {
    for (const member of await archive.getEntries()) {
      const payload = await member.getData(new Uint8ArrayWriter(), {
        checkSignature: true,
        useWebWorkers: false,
      });
      unpacked.set(member.filename, Buffer.from(payload));
    }
  } finally {
    await archive.close();
  }
  assert.deepEqual([...unpacked.keys()].sort(), [
    'db/000004.log',
    'db/CURRENT',
    'db/MANIFEST-000001',
    'level.dat',
  ]);
  for (const key of ['level.dat', 'db/CURRENT', 'db/MANIFEST-000001']) {
    assert.deepEqual(unpacked.get(key), await readFile(join(source, key)));
  }
  const original = await readFile(join(source, 'db', '000004.log'));
  const final = unpacked.get('db/000004.log');
  assert.deepEqual(final.subarray(0, original.length), original);
  const before = resolveLatestRecords(parseLevelDbLog(original));
  const after = resolveLatestRecords(parseLevelDbLog(final));
  assert.equal(before.size, after.size);
  const edits = [];
  for (const [key, record] of before) {
    const at = parseSubChunkKey(record.userKey);
    const next = after.get(key);
    if (!at) {
      assert.deepEqual(next.value, record.value);
      continue;
    }
    const first = await decodeBedrockSubChunk(record.value, at, nbtify);
    const last = await decodeBedrockSubChunk(next.value, at, nbtify);
    assert.equal(first.layers.length, last.layers.length);
    for (let layer = 0; layer < first.layers.length; layer++) {
      for (let i = 0; i < 4096; i++) {
        const read = ({ layers }) => layers[layer].palette[layers[layer].indices?.[i] ?? 0];
        const a = read(first),
          b = read(last);
        if (a.id === b.id) {
          assert.deepEqual(a, b);
          continue;
        }
        assert.equal(layer, 0);
        assert.match(a.id, /cobblestone$/);
        assert.match(b.id, /gold_block$/);
        edits.push([
          at.chunkX * 16 + (i >> 8),
          at.sectionY * 16 + (i & 15),
          at.chunkZ * 16 + ((i >> 4) & 15),
        ]);
      }
    }
  }
  assert.deepEqual(edits.sort(), [
    [-1, -12, 3],
    [0, 64, 0],
  ]);
  console.log(
    JSON.stringify({
      entries: unpacked.size,
      logicalRecords: after.size,
      edits,
      unchangedCells: 4096 * 3 - edits.length,
      archiveBytes: bytes.length,
    }),
  );
} finally {
  const actual = await realpath(dir);
  if (
    dirname(actual) !== (await realpath(tmpdir())) ||
    !basename(actual).startsWith('owf-w09-probe-')
  )
    throw Error('Unexpected temporary directory');
  await rm(actual, { recursive: true });
}
