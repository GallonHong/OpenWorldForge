// Offline build helper. No world, user configuration or game resources needed.
// Archivox 2.0.2, d3df54cf, Apache-2.0. Provenance and changes in THIRD_PARTY.md.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const root = process.argv[2];
if (!root)
  throw Error(
    'Usage: node tools/platform-bridge/generate-legacy-java.mjs <Archivox checkout> [--check]',
  );
const raw = readFileSync(resolve(root, 'packages/schematic/src/data/legacy-java-1.12.json'));
assert.equal(
  createHash('sha256').update(raw).digest('hex'),
  '6c636b5b92a3d46931cae3677faa8e3be25c9117fe0d6610a8ad98f423c3f4b1',
  'Unexpected registry revision',
);
const { states } = JSON.parse(raw);
const { java } = JSON.parse(readFileSync('crates/session/src/editing/bridge_data.json', 'utf8'));
const rows = [];
for (const [key, s] of Object.entries(states)) {
  const [id, data] = key.split(':').map(Number);
  assert.ok(id >= 0 && id <= 255 && data >= 0 && data <= 15);
  const [block, props] = s.replace(/\]$/, '').split('[');
  assert.ok(Object.hasOwn(java, block), s);
  const values = new Map((props?.split(',') ?? []).map((kv) => kv.split('=')));
  const [, ...fields] = java[block];
  const out = fields.map(([name, base, domain]) => {
    const value = values.get(name) ?? base;
    values.delete(name);
    assert.ok(domain.includes(value), s);
    return name + '=' + value;
  });
  assert.equal(values.size, 0, s);
  rows.push([id * 16 + data, 'minecraft:' + block, ...out]);
}
assert.equal(rows.length, 1691);
const text = rows
  .sort((a, b) => a[0] - b[0])
  .map((row) => row.join('\t') + '\n')
  .join('');
const path = 'crates/formats/src/legacy_java/states.tsv';
if (process.argv.includes('--check'))
  assert.equal(readFileSync(path, 'utf8').replaceAll('\r\n', '\n'), text);
else writeFileSync(path, text);
console.log('Verified ' + rows.length + ' legacy states.');
