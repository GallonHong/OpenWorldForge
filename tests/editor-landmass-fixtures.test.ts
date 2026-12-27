import { it, expect } from 'vitest';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { landmassFixture } from './editor-landmass-fixtures';
it('writes matching real Anvil and LevelDB worlds for the optional native journey', async () => {
  await mkdir(resolve('target'), { recursive: true });
  const root = await mkdtemp(resolve('target', 'landmass-fixtures-'));
  await landmassFixture(join(root, 'java'), false);
  await landmassFixture(join(root, 'bedrock'), true);
  const region = await readFile(join(root, 'java/region/r.0.0.mca'));
  expect(region.readUInt32BE(0)).toBeGreaterThan(0);
  expect(region.readUInt32BE(8 * 4)).toBeGreaterThan(0);
  const wal = await readFile(join(root, 'bedrock/db/000004.log'));
  expect(wal.readUInt32LE(15)).toBe(21);
  console.log('OWF_LANDMASS_FIXTURES=' + root);
});
