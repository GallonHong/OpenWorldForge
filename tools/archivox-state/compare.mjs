// Standalone differential compare against pinned Archivox state-rotation.ts (Node 24 native TS).
// Usage: node tools/archivox-state/compare.mjs --upstream ../owf-archivox-ref
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const idx = args.indexOf('--upstream');
const upstreamArg = idx >= 0 ? args[idx + 1] : undefined;
if (!upstreamArg) {
  console.error('Usage: node tools/archivox-state/compare.mjs --upstream <path-to-Archivox>');
  process.exit(1);
}

const upstreamPath = resolve(
  process.cwd(),
  upstreamArg,
  'packages/mod-resources/src/state-rotation.ts',
);
if (!existsSync(upstreamPath)) {
  console.error(`Upstream module not found: ${upstreamPath}`);
  process.exit(1);
}

const { rotateBlockState, rotateCopiedProperties, reflectCopiedPropertiesX } = await import(
  pathToFileURL(upstreamPath).href
);

function parseState(raw) {
  const bracket = raw.indexOf('[');
  if (bracket === -1) return { id: raw, props: {} };
  const id = raw.slice(0, bracket);
  const inner = raw.slice(bracket + 1, -1);
  const props = {};
  if (inner) {
    for (const part of inner.split(',')) {
      const eq = part.indexOf('=');
      props[part.slice(0, eq)] = part.slice(eq + 1);
    }
  }
  return { id, props };
}

function formatState(id, props) {
  const entries = Object.entries(props).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return entries.length ? `${id}[${entries.map(([k, v]) => `${k}=${v}`).join(',')}]` : id;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const curatedStates = [
  'minecraft:rail[shape=north_south]',
  'minecraft:rail[shape=east_west]',
  'minecraft:rail[shape=south_east]',
  'minecraft:rail[shape=south_west]',
  'minecraft:rail[shape=north_west]',
  'minecraft:rail[shape=north_east]',
  'minecraft:powered_rail[shape=ascending_north,powered=true]',
  'minecraft:detector_rail[shape=ascending_east]',
  'minecraft:activator_rail[shape=ascending_south]',
  'minecraft:oak_stairs[facing=north,half=top,shape=inner_left,waterlogged=true]',
  'minecraft:oak_door[facing=east,half=lower,hinge=left]',
  'minecraft:chest[facing=south,type=right]',
  'minecraft:oak_sign[rotation=0]',
  'minecraft:oak_sign[rotation=5]',
  'minecraft:oak_sign[rotation=15]',
  'minecraft:jigsaw[orientation=north_up]',
  'minecraft:oak_log[axis=x]',
  'minecraft:iron_bars[east=false,north=true,south=true,west=false]',
  'create:track[shape=ascending_north]',
  'mod:custom_rail[shape=south_east]',
  'minecraft:stone[weirdo_direction=2]',
];

const rotations = [0, 90, 180, 270];
const mirrors = ['none', 'x', 'z'];
const rng = mulberry32(0x20261223);
const cases = [];

for (const state of curatedStates) {
  for (const rot of rotations) {
    for (const mirror of mirrors) {
      cases.push({ state, rot, mirror, curated: true });
    }
  }
}

while (cases.length < 10_000) {
  const state = curatedStates[Math.floor(rng() * curatedStates.length)];
  const rot = rotations[Math.floor(rng() * rotations.length)];
  const mirror = mirrors[Math.floor(rng() * mirrors.length)];
  cases.push({ state, rot, mirror, curated: false });
}

const t0 = performance.now();
const input = cases.map((c) => `${c.state}\t${c.rot}\t${c.mirror}`).join('\n') + '\n';
const output = execFileSync(
  'cargo',
  [
    'run',
    '--quiet',
    '--release',
    '--locked',
    '-p',
    'owf-world',
    '--example',
    'state_transform_cli',
  ],
  { input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
);
const rustRows = output.trim().split('\n');
if (rustRows.length !== cases.length) {
  throw new Error(`Row count mismatch: ${rustRows.length} vs ${cases.length}`);
}

let exact = 0;
let upstreamRejectedOwfWarned = 0;
let intentionalModRailPolicy = 0;
let upstreamOnlyMirrorXSkippedZ = 0;
let mismatches = 0;
const firstExamples = [];

for (let i = 0; i < cases.length; i++) {
  const { state, rot, mirror } = cases[i];
  const [rustState, warnCountStr] = rustRows[i].split('\t');
  const warnCount = Number(warnCountStr);
  const turns = rot / 90;

  if (mirror === 'z') {
    upstreamOnlyMirrorXSkippedZ++;
    continue;
  }

  let upstreamState;
  try {
    const { id, props } = parseState(state);
    const reflected = mirror === 'x' ? reflectCopiedPropertiesX(id, props) : props;
    const rotated = rotateCopiedProperties(id, reflected, turns);
    upstreamState = formatState(id, rotated);
    // Also cross-check rotateBlockState for pure rotations.
    if (mirror === 'none' && id.startsWith('minecraft:')) {
      const alt = rotateBlockState(state, turns);
      if (alt !== upstreamState) {
        firstExamples.push(
          `upstream internal diff: ${state} rot=${rot}: ${alt} vs ${upstreamState}`,
        );
      }
    }
  } catch (err) {
    if (warnCount > 0) {
      upstreamRejectedOwfWarned++;
    } else {
      mismatches++;
      if (firstExamples.length < 10) {
        firstExamples.push(
          `REJECT vs NOWARN: ${state} rot=${rot} mirror=${mirror} | upstream=${err.message} | rust=${rustState}`,
        );
      }
    }
    continue;
  }

  if (upstreamState === rustState && warnCount === 0) {
    exact++;
  } else if (state.startsWith('mod:custom_rail[') && rustState === state && warnCount === 1) {
    intentionalModRailPolicy++;
  } else {
    mismatches++;
    if (firstExamples.length < 10) {
      firstExamples.push(
        `DIFF: ${state} rot=${rot} mirror=${mirror} | upstream=${upstreamState} | rust=${rustState} (warns=${warnCount})`,
      );
    }
  }
}

const elapsed = performance.now() - t0;
console.log(`Environment: Node ${process.version}, ${os.platform()} ${os.arch()}`);
console.log(`Total combinations: ${cases.length} (${elapsed.toFixed(1)} ms)`);
console.log(`  exact match (mirror=none|x): ${exact}`);
console.log(`  upstream rejected / OWF preserved+warned: ${upstreamRejectedOwfWarned}`);
console.log(
  `  intentional mod-rail whitelist policy (upstream regex vs OWF preserve+warn): ${intentionalModRailPolicy}`,
);
console.log(`  mirror=z (OWF-only; upstream provides reflectX): ${upstreamOnlyMirrorXSkippedZ}`);
console.log(`  unexpected mismatches: ${mismatches}`);
for (const ex of firstExamples) console.log(`  - ${ex}`);
if (mismatches > 0) process.exit(1);
