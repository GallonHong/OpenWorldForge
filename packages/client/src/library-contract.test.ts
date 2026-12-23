import { expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020';
import schema from '../../../contracts/library-asset.schema.json';
import example from '../../../contracts/library-asset.example.json';
import { MAX_ASSET_FILE_BYTES } from './assets';

const ajv = new Ajv2020().addSchema(schema, 'library');
const valid = ajv.getSchema('library')!;
const reference = ajv.getSchema('library#/$defs/reference')!;

it('accepts four supported formats on the matching platform, including the byte limit', () => {
  expect(valid(example)).toBe(true);
  for (const format of ['schem', 'nbt', 'litematic', 'mcstructure']) {
    const platform = format === 'mcstructure' ? 'bedrock' : 'java';
    expect(valid({ ...example, format, platform, bytes: MAX_ASSET_FILE_BYTES })).toBe(true);
    expect(valid({ ...example, format, platform: platform === 'java' ? 'bedrock' : 'java' })).toBe(
      false,
    );
  }
});

it('keeps display metadata separate from the persistent version reference', () => {
  const versions = [
    example,
    { ...example, version: 2, favorite: false },
    { ...example, assetId: 'house-002' },
  ];
  for (const row of versions) expect(valid(row)).toBe(true);
  const ref = { assetId: example.assetId, version: 1 };
  expect(reference(ref)).toBe(true);
  expect(versions.filter((v) => v.assetId === ref.assetId && v.version === ref.version)).toEqual([
    example,
  ]);
  for (const bad of [
    { assetId: ref.assetId },
    { ...ref, version: 0 },
    { ...ref, version: 'latest' },
    { ...ref, token: 7 },
    { ...ref, assetId: 42 },
  ])
    expect(reference(bad)).toBe(false);
});

it('rejects invalid identifiers, paths, unsupported metadata and ambiguous entries', () => {
  for (const patch of [
    { schema: 2 },
    { assetId: '../source' },
    { assetId: ' ' },
    { assetId: 'a'.repeat(129) },
    { version: 1.5 },
    { bytes: 0 },
    { bytes: MAX_ASSET_FILE_BYTES + 1 },
    { name: ' ' },
    { name: ' 仓库' },
    { name: 'a'.repeat(129) },
    { tags: ['x', 'x'] },
    { tags: [''] },
    { tags: Array.from({ length: 33 }, (_, i) => String(i)) },
    { updatedAt: -1 },
    { updatedAt: Number.MAX_SAFE_INTEGER + 1 },
    { format: 'mcworld' },
    { token: 1 },
    { path: '/tmp/private' },
  ])
    expect(valid({ ...example, ...patch }), JSON.stringify(patch)).toBe(false);
});
