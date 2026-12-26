// S08: two independent saves from the reviewed Riverbend schematic. The
// Archivox checkout and Chunker CLI are external tools, never redistributed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  readFileSync as read,
  writeFileSync,
  mkdirSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { join, resolve, sep, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha256Hex } from '../arnis/validate.mjs';
import { verifyOutputTarget } from '../arnis/verify.mjs';
import * as zip from '../../packages/client/node_modules/@zip.js/zip.js/index.js';
import '../district-scenarios/verifier.mjs';
const { stateParts } = await import('../../packages/client/src/archivox/exchange-common.ts');
const { decodeSchematic } = await import('../../packages/client/src/archivox/index.ts');
const ARCHIVOX = 'd3df54cf229ef47166b48de3a71d542ad08c44e6';
const CHUNKER = '63148e587f5ee5a2ca7ebae1079b235c82ae4d1eff8f7a8a8a3398332513dda6';
const create = (path, data) => writeFileSync(path, data, { flag: 'wx' });
const key = (x, y, z) => [x, y, z].join(',');
const idAlias = (id) => (id === 'minecraft:brick_block' ? 'minecraft:bricks' : id);
const at = (v, origin) => [v.x - origin.x - 22, v.y - origin.y + 59, v.z - origin.z - 22];
const list = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    assert(!e.isSymbolicLink(), 'No links in a generated world');
    const path = join(dir, e.name);
    return e.isDirectory() ? list(path) : [path];
  });
async function archiveBedrock(dir, dest, title) {
  const writer = new zip.ZipWriter(new zip.Uint8ArrayWriter());
  if (!existsSync(join(dir, 'levelname.txt')))
    await writer.add('levelname.txt', new zip.TextReader(title));
  for (const path of list(dir).sort()) {
    const name = path.slice(dir.length + 1).replaceAll('\\', '/');
    await writer.add(name, new zip.Uint8ArrayReader(read(path)));
  }
  create(dest, await writer.close());
}

// Compare actual world records, including the inventory. Compare only state
// fields with an explicit mapping; do not infer equivalence of every property.
export async function measure(path, format, doc, origin, spawn) {
  const entities = [];
  const w = await verifyOutputTarget(path, format, {
    collectBlocks: true,
    onBlockEntity: (e) => entities.push(e),
  });
  assert(w.ok && w.evidence.semantic_readback, w.error ?? w.dbDecodeError ?? 'Unreadable world');
  const java = format === 'java';
  assert.deepEqual((java ? w.level : w.levelDat).spawn, [spawn.x, spawn.y, spawn.z]);
  const blocks = java ? w.collectedBlocks : w.blocks;
  const map = new Map();
  for (const b of blocks) {
    if (!java && b.layer !== 0) continue;
    const [x, y, z, id, props] = java ? b : [b.x, b.y, b.z, b.id, b.states];
    if (y < origin.y) continue;
    const k = key(x - origin.x - 22, y - origin.y + 59, z - origin.z - 22);
    assert(!map.has(k), 'Duplicate source cell ' + k);
    map.set(k, { id: idAlias(id), props });
  }
  const expected = doc.blocks.filter(
    (b) => !['minecraft:air', 'minecraft:structure_void'].includes(b.state),
  );
  assert.equal(map.size, expected.length);
  for (const b of expected) {
    const k = key(b.x - 22, b.y + 59, b.z - 22);
    const cell = map.get(k),
      { name, properties: p } = stateParts(b.state);
    assert.equal(cell?.id, name, k);
    if (java) {
      for (const [k, v] of Object.entries(p)) assert.equal(cell.props[k], v);
    } else {
      if (name === 'minecraft:water') assert.equal(cell.props.liquid_depth, Number(p.level));
      if (name === 'minecraft:chest')
        assert.equal(cell.props['minecraft:cardinal_direction'], p.facing);
      if (name === 'minecraft:oak_log') assert.equal(cell.props.pillar_axis, p.axis);
      if (name === 'minecraft:lantern')
        assert.equal(Boolean(cell.props.hanging), p.hanging === 'true');
      if (name === 'minecraft:oak_leaves')
        assert.equal(Boolean(cell.props.persistent_bit), p.persistent === 'true');
    }
  }
  const chests = entities.filter((e) => e.id === (java ? 'minecraft:chest' : 'Chest'));
  assert.equal(chests.length, 1);
  const chest = chests[0];
  assert.deepEqual(at(chest, origin), [-16, 65, -10]);
  const slot = chest.Items.find((i) => Number(i.Slot) === 2);
  assert.equal(slot?.Name ?? slot?.id, 'minecraft:diamond');
  assert.equal(Number(slot.Count), 8);
  assert.equal(map.get('18,65,-18')?.id, 'minecraft:oak_log');
  assert.equal(map.get('-16,66,-9')?.id, 'minecraft:light_blue_stained_glass');
  let water = 0,
    steps = 0;
  for (let z = -8; z <= 8; z++) {
    for (let x = -5; x <= 5; x++) {
      assert.equal(map.get(key(x, 60, z))?.id, 'minecraft:water');
      for (let y = 61; y < 68; y++) assert(!map.has(key(x, y, z)), 'Waterway obstruction');
      assert(map.has(key(x, 68, z)), 'Missing deck');
      water++;
    }
  }
  for (let z = -16; z <= 16; z++) {
    for (const x of [-4, 0, 4]) {
      assert(
        map.has(key(x, 68, z)) && !map.has(key(x, 69, z)) && !map.has(key(x, 70, z)),
        'Missing landing or blocked path',
      );
      steps++;
    }
  }
  return {
    format,
    worldBlocks: blocks.length,
    sampleBlocks: map.size,
    waterColumns: water,
    clearance: 7,
    centerAndWalkSamples: steps,
    chest: { slot: 2, id: 'minecraft:diamond', count: 8 },
    clientWalk: 'unverified_requires_client',
    cableInspection: 'not_applicable_no_cable_in_sample',
  };
}

export async function exportRiverbend({ source, out, archivox, chunker }) {
  assert(!existsSync(out), 'Output already exists');
  const git = (...args) =>
    execFileSync('git', ['-C', archivox, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  assert.equal(git('rev-parse', 'HEAD'), ARCHIVOX, 'Expected the reviewed Archivox checkout');
  assert.equal(
    git(
      'status',
      '--porcelain',
      '--',
      'packages/world-save/src',
      'packages/core/src',
      'packages/schematic/src',
    ),
    '',
    'Use the reviewed upstream sources',
  );
  assert.equal(sha256Hex(read(chunker)), CHUNKER, 'Expected the tested Chunker CLI 1.21.0');
  assert(statSync(source).size <= 2 * 1024 * 1024, 'Riverbend input exceeds sample budget');
  const bytes = read(source),
    doc = await decodeSchematic(bytes);
  assert.deepEqual(doc.offset, [-22, 59, -22]);
  assert.deepEqual([doc.size.width, doc.size.height, doc.size.length], [45, 19, 45]);
  const kind = doc.blocks.find((b) => b.x === 22 && b.y === 9 && b.z === 22)?.state;
  assert(
    ['minecraft:gray_concrete', 'minecraft:stone_bricks'].includes(kind),
    'Unknown Riverbend surface',
  );
  const title =
    kind === 'minecraft:gray_concrete' ? 'OWF Riverbend Modern' : 'OWF Riverbend Harbor';
  const tool = (rel) =>
    import(pathToFileURL(resolve(archivox, 'packages/world-save/src', rel)).href);
  const { writeFlatWorld } = await tool('index.ts'),
    { levelDat } = await tool('levelDat.ts'),
    { flatTerrain } = await tool('terrain.ts');
  const seed = 17n,
    dst = resolve(out),
    java = join(dst, 'Java'),
    bedrock = join(dst, 'Bedrock'),
    archive = join(dst, 'Riverbend.mcworld');
  mkdirSync(dst);
  mkdirSync(java);
  // Reserve a fresh directory before any writes. Publish the verification
  // manifest last, so a partial failure never looks like a complete delivery.
  const put = (file, data) => {
    const target = resolve(java, file);
    assert(target.startsWith(java + sep));
    mkdirSync(dirname(target), { recursive: true });
    create(target, data);
  };
  const index = await writeFlatWorld(
    { levelName: title, seed },
    [{ id: 'riverbend', blocks: doc.blocks }],
    {
      async file(file, data) {
        if (file !== 'level.dat' && file !== 'index.json') put(file, data);
      },
      async close() {},
    },
  );
  const origin = index.stamps[0].bounds.min;
  // Use an open, supported road cell inside the written chunks. The upstream
  // gallery entrance normally sits six blocks beyond the outside of the plot.
  const spawn = { x: origin.x + 22, y: origin.y + 10, z: origin.z + 36, yaw: 180 };
  put('level.dat', await levelDat(title, seed, flatTerrain(), spawn, Date.now()));
  put('index.json', JSON.stringify({ ...index, spawn }, null, 2));
  const j = await measure(java, 'java', doc, origin, spawn);
  const snapshot = list(java).map((path) => [path, sha256Hex(read(path))]);
  execFileSync(
    'java',
    ['-Xmx2G', '-jar', chunker, '-i', java, '-o', bedrock, '-f', 'BEDROCK_1_21_100'],
    { windowsHide: true, timeout: 180000, stdio: 'pipe' },
  );
  for (const [file, hash] of snapshot) assert.equal(sha256Hex(read(file)), hash);
  await archiveBedrock(bedrock, archive, title);
  const b = await measure(archive, 'bedrock', doc, origin, spawn);
  assert(read(source).equals(bytes));
  const evidence = {
    schema: 1,
    title,
    archivox: ARCHIVOX,
    chunker: { version: '1.21.0', sha256: CHUNKER },
    sourceSha256: sha256Hex(bytes),
    source: 'OpenWorldForge Riverbend handmade test geometry',
    originalUnchanged: true,
    origin,
    spawn,
    java: j,
    bedrock: b,
  };
  create(join(dst, 'verification.json'), JSON.stringify(evidence, null, 2) + '\n');
  return evidence;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [source, out, archivox, chunker] = process.argv.slice(2);
  if (!chunker)
    throw Error(
      'node tools/riverbend/worlds.mjs <riverbend.schem> <new-dir> <archivox-checkout> <chunker-cli.jar>',
    );
  console.log(JSON.stringify(await exportRiverbend({ source, out, archivox, chunker }), null, 2));
}
