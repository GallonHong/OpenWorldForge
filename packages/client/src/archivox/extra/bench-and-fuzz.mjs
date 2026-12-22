// Standalone 1,200-case seeded random round-trip + medium-scale benchmark (not run by default Vitest).
// Usage: node packages/client/src/archivox/extra/bench-and-fuzz.mjs
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier) &&
      context.parentURL?.startsWith('file://')
    ) {
      const candidate = resolve(fileURLToPath(new URL('.', context.parentURL)), `${specifier}.ts`);
      if (existsSync(candidate)) {
        return nextResolve(`${specifier}.ts`, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const extra = await import(pathToFileURL(resolve(import.meta.dirname, 'index.ts')).href);
const index = await import(pathToFileURL(resolve(import.meta.dirname, '../index.ts')).href);

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makePalette(count) {
  return Array.from({ length: count }, (_, i) =>
    i === 0
      ? 'minecraft:stone'
      : i % 3 === 0
        ? `minecraft:oak_stairs[facing=north,half=bottom,shape=straight,waterlogged=${i % 2 === 0}]`
        : `test:block_${i}`,
  );
}

function canonical(blocks) {
  return blocks
    .map((b) => [b.x, b.y, b.z, b.state])
    .sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[0] - b[0]);
}

function medianAndMax(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return { median: sorted[Math.floor(sorted.length / 2)], max: sorted[sorted.length - 1] };
}

console.log(
  `Environment: Node ${process.version}, ${os.platform()} ${os.arch()}, ${os.cpus()[0]?.model ?? 'unknown CPU'}`,
);

// 1. 1,200 seeded random round-trips (600 .nbt + 600 .litematic).
const rng = mulberry32(0x20261223);
const paletteSizes = [2, 3, 5, 17, 33, 65, 129]; // covers 2, 3, 5, 6, 7, 8 bit widths + boundaries
let worst = { ms: 0, label: '' };
const fuzzStart = performance.now();

for (let i = 0; i < 1200; i++) {
  const format = i < 600 ? 'nbt' : 'litematic';
  const width = 1 + Math.floor(rng() * 11);
  const height = 1 + Math.floor(rng() * 7);
  const length = 1 + Math.floor(rng() * 11);
  const volume = width * height * length;
  const ox = -50 + Math.floor(rng() * 101);
  const oy = -20 + Math.floor(rng() * 41);
  const oz = -50 + Math.floor(rng() * 101);
  const pSize = paletteSizes[i % paletteSizes.length];
  const pool = makePalette(pSize);

  const used = new Set();
  const count = Math.floor(rng() * Math.min(volume, 40));
  const blocks = [];
  for (let b = 0; b < count; b++) {
    const x = Math.floor(rng() * width);
    const y = Math.floor(rng() * height);
    const z = Math.floor(rng() * length);
    const key = x + width * (z + length * y);
    if (used.has(key)) continue;
    used.add(key);
    blocks.push({ x, y, z, state: pool[Math.floor(rng() * pool.length)] });
  }

  const splitX = width > 1 && i % 3 === 0 ? 1 + Math.floor(rng() * (width - 1)) : 0;
  const doc = {
    ...index.createSchematic({ width, height, length }),
    offset: [ox, oy, oz],
    ...(format === 'litematic' && splitX > 0
      ? {
          regions: [
            { name: 'A', position: [ox, oy, oz], size: [splitX, height, length] },
            {
              name: 'B',
              position: [ox + width - 1, oy + height - 1, oz + length - 1],
              size: [-(width - splitX), -height, -length],
            },
          ],
        }
      : {}),
  };

  const t0 = performance.now();
  const encoded = await extra.encodeExtra(format, doc, blocks);
  const decoded = await extra.decodeExtra(format, encoded.bytes);
  const dt = performance.now() - t0;
  if (dt > worst.ms) {
    worst = {
      ms: dt,
      label: `${format} ${width}x${height}x${length} blocks=${blocks.length} palette=${pSize} regions=${doc.regions?.length ?? 1}`,
    };
  }
  assert.deepEqual(decoded.size, doc.size);
  assert.deepEqual(decoded.offset, format === 'nbt' ? [0, 0, 0] : doc.offset);
  assert.deepEqual(canonical(decoded.blocks), canonical(blocks));
}

console.log(
  `Fuzz: 1,200/1,200 passed in ${(performance.now() - fuzzStart).toFixed(1)} ms | worst: ${worst.ms.toFixed(2)} ms (${worst.label})`,
);

// 2. Medium-scale sparse and dense benchmarks.
async function runBench(label, format, width, height, length, dense, rounds = 5) {
  const doc = index.createSchematic({ width, height, length });
  const pool = makePalette(9);
  const blocks = [];
  for (let y = 0; y < height; y++) {
    for (let z = 0; z < length; z++) {
      for (let x = 0; x < width; x++) {
        if (dense || (x + y * 3 + z * 7) % 19 === 0) {
          blocks.push({ x, y, z, state: pool[(x + y + z) % pool.length] });
        }
      }
    }
  }

  const encodeMs = [];
  const decodeMs = [];
  let bytesLen = 0;
  const heapBefore = process.memoryUsage().heapUsed;
  for (let r = 0; r < rounds; r++) {
    const t0 = performance.now();
    const res = await extra.encodeExtra(format, doc, blocks);
    encodeMs.push(performance.now() - t0);
    bytesLen = res.bytes.byteLength;

    const t1 = performance.now();
    const dec = await extra.decodeExtra(format, res.bytes);
    decodeMs.push(performance.now() - t1);
    assert.equal(dec.blocks.length, blocks.length);
  }
  const heapDeltaMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);
  const enc = medianAndMax(encodeMs);
  const dec = medianAndMax(decodeMs);
  console.log(
    `  ${label.padEnd(28)} | blocks=${String(blocks.length).padStart(5)} | bytes=${String(bytesLen).padStart(7)} B | enc=${enc.median.toFixed(2)}/${enc.max.toFixed(2)} ms | dec=${dec.median.toFixed(2)}/${dec.max.toFixed(2)} ms | heapΔ=${heapDeltaMb.toFixed(2)} MiB`,
  );
}

console.log('\nBenchmarks (median/max):');
await runBench('nbt 32x16x32 sparse', 'nbt', 32, 16, 32, false);
await runBench('nbt 32x16x32 dense', 'nbt', 32, 16, 32, true);
await runBench('nbt 48x24x48 sparse', 'nbt', 48, 24, 48, false, 3);
await runBench('litematic 32x16x32 sparse', 'litematic', 32, 16, 32, false);
await runBench('litematic 32x16x32 dense', 'litematic', 32, 16, 32, true);
await runBench('litematic 48x24x48 sparse', 'litematic', 48, 24, 48, false, 3);
