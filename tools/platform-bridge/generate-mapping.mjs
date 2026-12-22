// Reproducible offline generator for Rust Java 1.20.1 <-> Bedrock 1.20.0 bridge data.
// Usage: node tools/platform-bridge/generate-mapping.mjs --upstream ../owf-archivox-ref
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const args = process.argv.slice(2);
const idx = args.indexOf('--upstream');
const upstreamArg = idx >= 0 ? args[idx + 1] : undefined;
if (!upstreamArg) {
  console.error(
    'Usage: node tools/platform-bridge/generate-mapping.mjs --upstream <path-to-Archivox>',
  );
  process.exit(1);
}

const dataDir = resolve(process.cwd(), upstreamArg, 'packages/schematic/src/data');
const javaPath = resolve(dataDir, 'java-1.20.1.json');
const bedrockPath = resolve(dataDir, 'bedrock-1.20.0.json');
if (!existsSync(javaPath) || !existsSync(bedrockPath)) {
  console.error(`Missing upstream mapping files in ${dataDir}`);
  process.exit(1);
}

const javaRaw = readFileSync(javaPath);
const bedrockRaw = readFileSync(bedrockPath);
const javaSha256 = createHash('sha256').update(javaRaw).digest('hex');
const bedrockSha256 = createHash('sha256').update(bedrockRaw).digest('hex');

const javaCatalog = JSON.parse(javaRaw.toString('utf8'));
const bedrockData = JSON.parse(bedrockRaw.toString('utf8'));

function canonicalBedrockKey(name, states) {
  const keys = Object.keys(states).sort();
  return `${name}|${keys.map((k) => `${k}=${typeof states[k]}:${String(states[k])}`).join(',')}`;
}

function isLossyGroup(name, props) {
  if (name.endsWith('_stairs') && props.shape && props.shape !== 'straight') return true;
  if (name === 'minecraft:note_block' && props.note && props.note !== '0') return true;
  if (name.endsWith('_bed') && name !== 'minecraft:red_bed') return true;
  if (name.endsWith('_banner')) return true;
  if (name.startsWith('minecraft:potted_')) return true;
  if ((name === 'minecraft:chest' || name === 'minecraft:trapped_chest') && props.type !== 'single')
    return true;
  return false;
}

// Compute exhaustive statistics across all Java 1.20.1 states.
let totalJava = 0;
let mappedJava = 0;
let unmappedJava = 0;
let waterloggedJava = 0;
let lossyJava = 0;
const reverse = new Map();

for (const [id, entry] of Object.entries(javaCatalog)) {
  const [first, ...fields] = entry;
  const fullName = `minecraft:${id}`;
  const count = fields.reduce((acc, [, , values]) => acc * values.length, 1);
  for (let offset = 0; offset < count; offset++) {
    totalJava++;
    let rem = offset;
    const props = {};
    for (let f = fields.length - 1; f >= 0; f--) {
      const [key, , values] = fields[f];
      props[key] = values[rem % values.length];
      rem = Math.floor(rem / values.length);
    }
    const javaId = first + offset;
    const bedIdx = bedrockData.javaToBedrock[javaId];
    if (bedIdx === undefined || bedIdx < 0 || !bedrockData.palette[bedIdx]) {
      unmappedJava++;
      continue;
    }
    mappedJava++;
    if (props.waterlogged === 'true') waterloggedJava++;
    const lossy = isLossyGroup(fullName, props);
    if (lossy) lossyJava++;

    const [bName, bStates] = bedrockData.palette[bedIdx];
    const rKey = `${canonicalBedrockKey(bName, bStates)}|w=${props.waterlogged === 'true' ? 1 : 0}`;
    if (!reverse.has(rKey)) reverse.set(rKey, []);
    reverse.get(rKey).push({ name: fullName, lossy });
  }
}

let reversibleUnique = 0;
let reversibleAmbiguous = 0;
for (const candidates of reverse.values()) {
  if (candidates.length === 1 && !candidates[0].lossy) {
    reversibleUnique++;
  } else {
    reversibleAmbiguous++;
  }
}

const output = {
  source: {
    upstream: 'ariamather/Archivox',
    commit: 'd3df54cf229ef47166b48de3a71d542ad08c44e6',
    javaSha256,
    bedrockSha256,
  },
  bedrockVersion: bedrockData.version,
  java: javaCatalog,
  bedrockPalette: bedrockData.palette,
  javaToBedrock: bedrockData.javaToBedrock,
};

const outPath = resolve(process.cwd(), 'crates/session/src/editing/bridge_data.json');
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(output));

console.log(`Wrote ${outPath} (${Buffer.byteLength(JSON.stringify(output))} bytes)`);
console.log(`Java SHA-256:    ${javaSha256}`);
console.log(`Bedrock SHA-256: ${bedrockSha256}`);
console.log(`Bedrock version: ${bedrockData.version}`);
console.log(`Java block types: ${Object.keys(javaCatalog).length}`);
console.log(`Java states total: ${totalJava}`);
console.log(`  mapped to Bedrock: ${mappedJava}`);
console.log(`  unmapped: ${unmappedJava}`);
console.log(`  waterlogged=true mapped: ${waterloggedJava}`);
console.log(`  lossy-group flagged: ${lossyJava}`);
console.log(`Bedrock reverse keys: ${reverse.size}`);
console.log(`  unique non-lossy reversible: ${reversibleUnique}`);
console.log(`  ambiguous or lossy-group: ${reversibleAmbiguous}`);
