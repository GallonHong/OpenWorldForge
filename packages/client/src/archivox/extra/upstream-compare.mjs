// Standalone upstream differential comparison script (not run by CI / Vitest).
// Usage: node packages/client/src/archivox/extra/upstream-compare.mjs --upstream ../owf-archivox-ref
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const flagIndex = args.indexOf('--upstream');
const upstreamArg = flagIndex >= 0 ? args[flagIndex + 1] : undefined;
if (!upstreamArg) {
  console.error('Usage: node upstream-compare.mjs --upstream <path-to-Archivox-checkout>');
  process.exit(1);
}

const upstreamRoot = resolve(process.cwd(), upstreamArg);
const upstreamExchange = resolve(upstreamRoot, 'packages/schematic/src/exchange.ts');
if (!existsSync(upstreamExchange)) {
  console.error(`Upstream entry not found: ${upstreamExchange}`);
  process.exit(1);
}

// Resolve extensionless relative TS imports inside local packages/client/src/archivox/.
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

const localExtra = await import(pathToFileURL(resolve(import.meta.dirname, 'index.ts')).href);
const localIndex = await import(pathToFileURL(resolve(import.meta.dirname, '../index.ts')).href);
const upstream = await import(pathToFileURL(upstreamExchange).href);
const nbtifyPath = resolve(import.meta.dirname, '../../../../node_modules/nbtify/dist/index.js');
const { Int16, read, write } = await import(
  existsSync(nbtifyPath) ? pathToFileURL(nbtifyPath).href : 'nbtify'
);

async function normalizeOutput(format, bytes) {
  const { data } = await read(bytes, { endian: 'big', compression: 'gzip', rootName: '' });
  if (format === 'litematic' && data.Metadata) {
    data.Metadata.TimeModified = 0n;
  }
  return data;
}

const entity = await write(
  { Id: 'minecraft:chest', Pos: new Int32Array([1, 0, 1]), Data: { Tag: new Int16(5) } },
  { endian: 'big', rootName: '' },
);

const cases = [
  {
    name: 'nbt-standard-1201',
    format: 'nbt',
    doc: {
      ...localIndex.createSchematic({ width: 4, height: 2, length: 3 }),
      offset: [-3, 1, 2],
    },
    blocks: [
      { x: 0, y: 0, z: 0, state: 'minecraft:oak_stairs[facing=north,half=bottom,shape=straight]' },
      { x: 1, y: 0, z: 1, state: 'minecraft:chest[facing=east]', entity },
      { x: 3, y: 1, z: 2, state: 'create:copycat_panel[facing=west,waterlogged=false]' },
    ],
    options: {},
    expectSame: true,
  },
  {
    name: 'nbt-unmapped-state-no-catalog',
    format: 'nbt',
    doc: localIndex.createSchematic({ width: 2, height: 1, length: 1 }),
    blocks: [{ x: 0, y: 0, z: 0, state: 'minecraft:pale_oak_planks' }],
    options: {},
    expectSame: false,
    note: '本地排除 java-catalog.ts，不发出 1.20.1 原版方块表警告；数据与字节语义一致。',
  },
  {
    name: 'litematic-signed-multi-region',
    format: 'litematic',
    doc: {
      ...localIndex.createSchematic({ width: 6, height: 2, length: 4 }),
      title: 'CompareLite',
      offset: [-4, -1, 2],
      regions: [
        { name: 'West', position: [-4, -1, 2], size: [2, 2, 4] },
        { name: 'East', position: [1, -1, 5], size: [-4, 2, -4] },
      ],
    },
    blocks: [
      { x: 0, y: 0, z: 0, state: 'minecraft:stone' },
      { x: 3, y: 1, z: 2, state: 'minecraft:chest[facing=south]', entity },
    ],
    options: {},
    expectSame: true,
  },
  {
    name: 'litematic-unknown-dv-unmapped-state',
    format: 'litematic',
    doc: localIndex.createSchematic({ width: 1, height: 1, length: 1 }, -1),
    blocks: [{ x: 0, y: 0, z: 0, state: 'minecraft:pale_oak_planks' }],
    options: {},
    expectSame: false,
    note: '上游因 java-catalog.ts 拒绝导出；本地排除映射表，改为显式警告并按 3465 原样写入。',
  },
  {
    name: 'litematic-invalid-version-rejection',
    format: 'litematic',
    doc: localIndex.createSchematic({ width: 1, height: 1, length: 1 }),
    blocks: [{ x: 0, y: 0, z: 0, state: 'minecraft:stone' }],
    options: { litematicaVersion: 9 },
    expectSame: false,
    note: '本地显式拒绝超出 v4–v7 的 litematicaVersion。',
  },
];

let exactMatches = 0;
let documentedDiffs = 0;

for (const testCase of cases) {
  let localOutcome;
  let upstreamOutcome;
  try {
    const res = await localExtra.encodeExtra(
      testCase.format,
      testCase.doc,
      testCase.blocks,
      testCase.options,
    );
    const decoded = await localExtra.decodeExtra(testCase.format, res.bytes);
    localOutcome = {
      ok: true,
      warnings: [...res.warnings],
      nbt: await normalizeOutput(testCase.format, res.bytes),
      blocks: decoded.blocks.map((b) => [b.x, b.y, b.z, b.state]),
    };
  } catch (err) {
    localOutcome = { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  try {
    const res = await upstream.encodeBlueprint(
      testCase.format,
      testCase.doc,
      testCase.blocks,
      testCase.options,
    );
    const decoded = await upstream.decodeBlueprint(testCase.format, res.bytes);
    upstreamOutcome = {
      ok: true,
      warnings: [...res.warnings],
      nbt: await normalizeOutput(testCase.format, res.bytes),
      blocks: decoded.blocks.map((b) => [b.x, b.y, b.z, b.state]),
    };
  } catch (err) {
    upstreamOutcome = { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  if (testCase.expectSame) {
    assert.deepEqual(localOutcome, upstreamOutcome, `Unexpected diff in ${testCase.name}`);
    exactMatches++;
    console.log(`[EXACT] ${testCase.name}: 输出 NBT、解码结果与警告完全一致`);
  } else {
    documentedDiffs++;
    console.log(`[DIFF ] ${testCase.name}: ${testCase.note}`);
    console.log(
      `  upstream: ${upstreamOutcome.ok ? `ok (warnings=${JSON.stringify(upstreamOutcome.warnings)})` : `err (${upstreamOutcome.error})`}`,
    );
    console.log(
      `  local   : ${localOutcome.ok ? `ok (warnings=${JSON.stringify(localOutcome.warnings)})` : `err (${localOutcome.error})`}`,
    );
  }
}

console.log(
  `\nSummary: ${exactMatches} exact match(es), ${documentedDiffs} documented difference(s).`,
);
