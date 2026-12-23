// Run from the repository root on Node 24. Never overwrite an existing output.
import { registerHooks } from 'node:module';
import { existsSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

// Same Node TS resolution as the Archivox interchange benchmarks, plus barrel imports.
registerHooks({
  resolve(id, ctx, next) {
    if (id.startsWith('.') && ctx.parentURL?.startsWith('file:')) {
      for (const suffix of ['.ts', '/index.ts']) {
        const url = new URL(id + suffix, ctx.parentURL);
        if (existsSync(url)) return next(url.href, ctx);
      }
    }
    return next(id, ctx);
  },
});
const { createSchematic, encodeSchematic, decodeSchematic } =
  await import('../../packages/client/src/archivox/index.ts');
const { schematicInput } = await import('../../packages/client/src/blueprints.ts');

function run(cmd, small, input) {
  const args = [
    'run',
    '--quiet',
    '--locked',
    '-p',
    'owf-session',
    '--example',
    'terrain_tile',
    '--',
    cmd,
  ];
  if (small) args.push('small');
  return JSON.parse(
    execFileSync('cargo', args, {
      input,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    }).toString(),
  );
}

const [path, seed = '1898', mode = 'full'] = process.argv.slice(2);
if (!path?.endsWith('.schem') || !/^\d{1,20}$/.test(seed) || !['full', 'small'].includes(mode))
  throw Error('node tools/terrain/river-valley.mjs output.schem [u64 seed] [full|small]');
const small = mode === 'small';
const {
  tile: {
    origin: [x0, z0],
    size: [width, length],
    ground,
    water,
  },
  steps,
  pines,
} = run(seed, small);
const bottom = Math.min(...ground) - 1;
const top = Math.max(
  ...ground,
  ...water.filter((y) => y !== null),
  ...pines.map((i) => ground[i] + 7),
);
const height = 1 + top - bottom;
assert.ok(width * length * height <= (small ? 65536 : 1000000));
const blocks = [];
function put(x, y, z, name) {
  blocks.push({ x, y: y - bottom, z, state: 'minecraft:' + name });
}
for (let i = 0; i < ground.length; i++) {
  const x = i % width,
    z = Math.floor(i / width),
    h = ground[i];
  const surface =
    h <= 63 ? 'sand' : h >= 87 ? 'snow_block' : steps[i] >= 3 ? 'stone' : 'grass_block';
  for (let y = bottom; y < h; y++)
    put(x, y, z, h - y <= 2 && surface === 'grass_block' ? 'dirt' : 'stone');
  put(x, h, z, surface);
  if (water[i] !== null) for (let y = h + 1; y <= water[i]; y++) put(x, y, z, 'water[level=0]');
}
// Keep foliage inside the sample and avoid overwriting adjacent terrain or trunks.
const reserved = new Set();
let trees = 0;
for (const i of pines) {
  const x = i % width,
    z = Math.floor(i / width),
    base = ground[i];
  if (x < 2 || z < 2 || x >= width - 2 || z >= length - 2 || reserved.has(i)) continue;
  for (let a = -4; a <= 4; a++) for (let b = -4; b <= 4; b++) reserved.add(i + a + b * width);
  trees++;
  for (let y = 1; y <= 6; y++) put(x, base + y, z, 'spruce_log[axis=y]');
  for (const [dy, r] of [
    [3, 2],
    [4, 1],
    [5, 2],
    [6, 1],
    [7, 0],
  ]) {
    for (let a = -r; a <= r; a++)
      for (let b = -r; b <= r; b++) {
        if (
          (a === 0 && b === 0 && dy <= 6) ||
          a * a + b * b > r * r + 1 ||
          ground[i + a + b * width] >= base + dy
        )
          continue;
        put(x + a, base + dy, z + b, 'spruce_leaves[distance=1,persistent=true,waterlogged=false]');
      }
  }
}
const offset = [x0, bottom, z0];
const size = { width, height, length };
const bytes = await encodeSchematic({ ...createSchematic(size, 3465), offset }, blocks);
const decoded = await decodeSchematic(bytes);
assert.deepEqual(decoded.size, size);
assert.deepEqual(decoded.offset, offset);
assert.equal(decoded.blocks.length, blocks.length);
const key = ({ x, y, z }) => x + width * (z + length * y);
const expected = new Map(blocks.map((b) => [key(b), b.state]));
for (const b of decoded.blocks) {
  assert.equal(expected.get(key(b)), b.state);
  expected.delete(key(b));
}
assert.equal(expected.size, 0);
const input = await schematicInput('river.schem', bytes);
const check = run('verify', small, input.bytes);
assert.ok(check.pages > 0);
if (small) assert.equal(check.placedAndUndone, blocks.length);
writeFileSync(resolve(path), bytes, { flag: 'wx' });
console.log({ path, seed, size, offset, trees, blocks: blocks.length, ...check });
