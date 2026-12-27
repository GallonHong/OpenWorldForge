import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Int8, Int32, write } from '../packages/client/node_modules/nbtify/dist/index.js';
import { writeWorldFixture } from './world-browser-fixtures';
import {
  writeBedrockExportFixture,
  nbt,
  persistent,
  u32,
  sized,
  wal,
} from './world-export-fixtures';

const names = ['air', 'cobblestone', 'water', 'oak_planks'];
// Same X/Z plan on both platforms. The X-axis bridge crosses a region seam,
// above a channel with open air between the two. Towers are outside 3x3.
function material(x: number, y: number, z: number) {
  const channel = z >= 2 && z <= 10;
  if (y === 0) return channel ? 2 : 1;
  if (channel && z >= 3 && z <= 7) {
    if (y === 8) return z === 5 && (x & 7) < 4 ? 1 : 3;
    if (y < 8 && (x & 31) === 12 && z >= 4 && z <= 6) return 1;
  }
  if (
    x >= 35 &&
    x <= 47 &&
    z >= 18 &&
    z <= 30 &&
    (y === 15 || x === 35 || x === 47 || z === 18 || z === 30)
  )
    return y === 15 ? 3 : 1;
  if (
    x >= -47 &&
    x <= -33 &&
    z >= -24 &&
    z <= -12 &&
    y <= 11 &&
    (y === 11 || x === -47 || x === -33 || z === -24 || z === -12)
  )
    return 3;
  return 0;
}
async function javaChunk(cx: number, cz: number, x0: number) {
  const data = new BigInt64Array(256);
  for (let y = 0; y < 16; y++)
    for (let z = 0; z < 16; z++)
      for (let x = 0; x < 16; x++) {
        const id = material(x0 * 16 + x, y, cz * 16 + z);
        if (id) data[y * 16 + z] = data[y * 16 + z]! | (BigInt(id) << BigInt(x * 4));
      }
  const payload = Buffer.from(
    await write(
      {
        DataVersion: new Int32(3465),
        Status: 'minecraft:full',
        xPos: new Int32(cx),
        zPos: new Int32(cz),
        sections: [
          {
            Y: new Int8(4),
            block_states: { palette: names.map((name) => ({ Name: 'minecraft:' + name })), data },
          },
        ],
        block_entities: [],
      },
      { endian: 'big', rootName: '', compression: null },
    ),
  );
  return Buffer.concat([u32(payload.length + 1).swap32(), Buffer.from([3]), payload]);
}
export async function writeLodFixture(root: string, bedrock: boolean, side: 1024 | 4096) {
  const locations = side === 4096 ? [0, 128] : [0];
  if (!bedrock) {
    const replacement = new Map<string, Buffer>();
    for (const center of locations)
      for (let x = -5; x <= 5; x++)
        for (let z = -2; z <= 2; z++)
          replacement.set(center + x + ',' + z, await javaChunk(center + x, z, x));
    return writeWorldFixture(root, side, replacement);
  }
  // Extend a newly created W09 directory with complete main-world columns.
  // Storage v9 uses XZY rather than Java's YZX layout.
  await writeBedrockExportFixture(root);
  const special = new Map<string, Buffer>();
  for (let x = -5; x <= 5; x++)
    for (let z = -2; z <= 2; z++) {
      const layer = await persistent(names, (dx, y, dz) => material(x * 16 + dx, y, z * 16 + dz));
      for (const center of locations)
        special.set(center + x + ',' + z, Buffer.concat([Buffer.from([9, 1, 4]), layer]));
    }
  const words = Buffer.alloc(512);
  for (let i = 0; i < words.length; i += 4) words.writeUInt32LE(0x00010001, i);
  const palette = await Promise.all(
    ['air', 'cobblestone'].map((name) =>
      nbt({ name: 'minecraft:' + name, states: {}, version: new Int32(18087969) }),
    ),
  );
  const floor =
    process.env.OWF_LOD_EXTRA_PALETTE === '1'
      ? Buffer.concat([
          Buffer.from([9, 1, 4]),
          await persistent(['air', 'cobblestone', 'stone'], (x, y, z) =>
            y === 0 ? (x === z ? 2 : 1) : 0,
          ),
        ])
      : Buffer.concat([Buffer.from([9, 1, 4, 2]), words, u32(2), ...palette]);
  let batch: Buffer[] = [],
    length = 0,
    sequence = 20,
    bytes = 0,
    log = 5;
  const pages: Buffer[] = [];
  const flush = () => {
    if (!batch.length) return;
    const record = wal(Buffer.concat([u32(sequence), u32(0), u32(batch.length), ...batch]));
    const page = Buffer.alloc(32768);
    record.copy(page);
    pages.push(page);
    sequence += batch.length;
    batch = [];
    length = 0;
  };
  const save = async () => {
    if (!pages.length) return;
    const data = Buffer.concat(pages);
    await writeFile(join(root, 'db', String(log++).padStart(6, '0') + '.log'), data, {
      flag: 'wx',
    });
    bytes += data.length;
    pages.length = 0;
  };
  const chunks = side / 16;
  const west = side === 1024 ? -32 : -64;
  for (let x = west; x < west + chunks; x++)
    for (let z = -chunks / 2; z < chunks / 2; z++) {
      const key = Buffer.concat([u32(x), u32(z), Buffer.from([47, 4])]);
      const item = Buffer.concat([
        Buffer.from([1]),
        sized(key),
        sized(special.get(x + ',' + z) ?? floor),
      ]);
      if (length + item.length > 32740) flush();
      if (pages.length === 480) await save();
      batch.push(item);
      length += item.length;
    }
  flush();
  await save();
  return { root, side, regions: (side / 512) ** 2, chunks: chunks ** 2, bytes };
}
