import { strict as assert } from 'node:assert';
import { mkdir, mkdtemp, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { it, expect } from 'vitest';
import { read, type CompoundTag } from '../packages/client/node_modules/nbtify/dist/index.js';
import { fixtureBlock, writeWorldFixture } from './world-browser-fixtures';

// Explicitly run this disk benchmark under target. Leave the files for desktop QA.
it('checks every real coordinate and every non-air layer in both bounded Java worlds', async () => {
  const target = resolve('target');
  await mkdir(target, { recursive: true });
  const dir = await mkdtemp(join(target, 'world-browser-fixtures-'));
  console.info('W04 fixtures', dir);
  const initial = new Map<string, Buffer>();
  for (const side of [1024, 4096] as const) {
    const root = join(dir, String(side));
    const result = await writeWorldFixture(root, side);
    await expect(writeWorldFixture(root, side)).rejects.toMatchObject({ code: 'EEXIST' });
    const level = await read(await readFile(join(root, 'level.dat')), {
      rootName: true,
      endian: 'big',
      compression: 'gzip',
      bedrockLevel: false,
    });
    const meta = (level.data as CompoundTag).Data as CompoundTag;
    expect([Number(meta.SpawnX), Number(meta.SpawnY), Number(meta.SpawnZ)]).toEqual([0, 65, 0]);
    const region = join(root, 'region');
    const files = await readdir(region);
    expect(files).toHaveLength((side / 512) ** 2);
    let chunks = 0,
      markers = 0,
      first = 0,
      second = 0;
    for (const name of files) {
      const [rx, rz] = name.split('.').slice(1, 3).map(Number) as [number, number];
      const bytes = await readFile(join(region, name));
      assert.equal(bytes.length, 1026 * 4096);
      for (let slot = 0; slot < 1024; slot++) {
        const entry = bytes.readUInt32BE(slot * 4);
        assert.equal(entry, (slot + 2) * 256 + 1);
        const pos = (entry >>> 8) * 4096;
        const len = bytes.readUInt32BE(pos);
        assert.equal(bytes[pos + 4], 3);
        assert.ok(len > 1 && len <= 4092);
        const payload = bytes.subarray(pos + 5, pos + 4 + len);
        const data = (
          await read(payload, {
            endian: 'big',
            rootName: true,
            compression: null,
            bedrockLevel: false,
          })
        ).data as CompoundTag;
        const cx = Number(data.xPos),
          cz = Number(data.zPos);
        assert.equal(cx, rx * 32 + (slot % 32));
        assert.equal(cz, rz * 32 + Math.floor(slot / 32));
        const section = (data.sections as CompoundTag[])[0]!;
        assert.equal(Number(section.Y), 4);
        const states = section.block_states as CompoundTag;
        const palette = states.palette as CompoundTag[];
        const words = states.data as BigInt64Array;
        assert.equal(palette[0]!.Name, 'minecraft:air');
        assert.equal(palette[1]!.Name, 'minecraft:stone');
        assert.equal(words.length, 256);
        for (let z = 0; z < 16; z++) {
          if (words[z] === 0x1111111111111111n) continue;
          for (let x = 0; x < 16; x++) {
            const index = Number((words[z]! >> BigInt(4 * x)) & 15n);
            assert.equal(palette[index]!.Name, fixtureBlock(cx * 16 + x, cz * 16 + z));
            if (index === 2) markers++;
          }
        }
        assert.ok(words.subarray(16).every((word) => word === 0n));
        if (Math.abs(cx) <= 1 && Math.abs(cz) <= 1) {
          first++;
          const key = cx + ',' + cz;
          if (side === 1024) initial.set(key, Buffer.from(payload));
          else assert.deepEqual(payload, initial.get(key));
        }
        if (Math.abs(cx - 128) <= 1 && Math.abs(cz) <= 1) second++;
        chunks++;
      }
    }
    expect(chunks).toBe((side / 16) ** 2);
    expect(result.chunks).toBe(chunks);
    expect(markers).toBe(side === 1024 ? 9 : 16);
    expect(first).toBe(9);
    expect(second).toBe(side === 1024 ? 0 : 9);
  }
}, 120000);
