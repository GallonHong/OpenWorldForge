import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

// Reuse the client's pinned AJV for offline contract checks.
const requireClient = createRequire(new URL('../../packages/client/package.json', import.meta.url));
const Ajv = requireClient('ajv/dist/2020').default;
const read = (file) =>
  JSON.parse(readFileSync(new URL('../../contracts/' + file + '.json', import.meta.url), 'utf8'));
const ajv = new Ajv();
const request = ajv.compile(read('building-request.schema'));
const reply = ajv.compile(read('building-preview.schema'));
const sample = read('building-request.example');
test('shop request matches the shared sample and grants no authority', () => {
  assert.ok(request(sample));
  const [op] = sample.operations;
  for (const bad of [
    { schema: 2 },
    { requestId: '' },
    { token: 123 },
    { commit: true },
    { previewId: 'x' },
    { baseRevision: -1 },
    { operations: [] },
    { operations: Array(257).fill(op) },
    { operations: [{ ...op, min: [1.2, 3, 4] }] },
    { operations: [{ ...op, max: [0, 2147483648, 1] }] },
    { operations: [{ ...op, block: { ...op.block, nbt: 'untrusted' } }] },
    { selection: { ...sample.selection, protected: false } },
  ]) {
    assert.equal(request({ ...sample, ...bad }), false);
  }
});
test('a rejected request never returns an applicable preview', () => {
  const ok = {
    requestId: sample.requestId,
    baseRevision: 0,
    previewId: 'p1',
    changed: 1,
    warnings: [],
  };
  const error = { code: 'protected', message: '受保护的首层', at: [-16, 64, 1] };
  assert.ok(reply(ok));
  assert.ok(reply({ requestId: ok.requestId, error }));
  for (const bad of [
    { ...ok, error },
    { ...ok, changed: 0 },
    { ...ok, changed: 65537 },
    { ...ok, previewId: '' },
    { ...ok, token: 4 },
  ])
    assert.equal(reply(bad), false);
});
