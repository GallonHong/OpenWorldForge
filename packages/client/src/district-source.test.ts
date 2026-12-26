import { test, expect } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { districtInput } from './riverbend';

test('real Riverbend extension is a bounded Sponge source with the protected chest', async () => {
  const scene = await districtInput();
  expect(scene.blueprint?.entities).toBe(1);
  const n = new DataView(scene.bytes.buffer, scene.bytes.byteOffset).getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(scene.bytes.slice(8, 8 + n)));
  expect(header.size).toEqual([96, 19, 70]);
  expect(header.offset).toEqual([-56, 59, -22]);
  if (process.env.OWF_DISTRICT_SOURCE === '1') {
    await writeFile('target/generation.ows1', scene.bytes, { flag: 'wx' });
    await writeFile('target/generation.schem', scene.blueprint!.original, { flag: 'wx' });
  }
}, 25000);
