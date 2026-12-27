import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  Int32,
  write,
  type CompoundTag,
} from '../packages/client/node_modules/nbtify/dist/index.js';

export function u32(n: number) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
}
export function sized(bytes: Buffer) {
  let n = bytes.length;
  const prefix = [];
  while (n >= 128) {
    prefix.push(n | 128);
    n >>>= 7;
  }
  return Buffer.concat([Buffer.from([...prefix, n]), bytes]);
}
// Deliberately independent from the production CRC32C lookup table.
export function wal(body: Buffer) {
  const fragment = Buffer.concat([Buffer.from([1]), body]);
  if (fragment.length + 6 >= 32768) throw Error('Fixture too large');
  let crc = 0xffffffff;
  for (const b of fragment) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0x82f63b78 : 0);
  }
  crc = ~crc;
  const header = Buffer.alloc(6);
  header.writeUInt32LE((((crc >>> 15) | (crc << 17)) + 0xa282ead8) >>> 0);
  header.writeUInt16LE(body.length, 4);
  return Buffer.concat([header, fragment]);
}
export async function nbt(tag: CompoundTag) {
  return Buffer.from(
    await write(tag, { rootName: '', endian: 'little', bedrockLevel: false, compression: null }),
  );
}
export async function persistent(
  names: string[],
  get: (x: number, y: number, z: number) => number,
) {
  const data = Buffer.alloc(1024);
  for (let i = 0; i < 4096; i++)
    data[i >> 2] = data[i >> 2]! | (get(i >> 8, i & 15, (i >> 4) & 15) << (2 * (i % 4)));
  const palette = await Promise.all(
    names.map((name) =>
      nbt({ name: 'minecraft:' + name, states: {}, version: new Int32(18087969) }),
    ),
  );
  return Buffer.concat([Buffer.from([4]), data, u32(names.length), ...palette]);
}

/** New, synthetic LevelDB directory. Editing samples [-1,-12,3] and [0,64,0]
 * are plain cobblestone. Preserve the chest at [-4,-11,3] and water at [-12,-12,7].
 * This is a loader fixture, not a client-generated game world. */
export async function writeBedrockExportFixture(root: string) {
  await mkdir(root);
  const db = join(root, 'db');
  await mkdir(db);
  const put = (name: string, data: Buffer) => writeFile(join(db, name), data, { flag: 'wx' });
  const level = await nbt({
    LevelName: 'OWF W09',
    StorageVersion: new Int32(10),
    SpawnX: new Int32(0),
    SpawnY: new Int32(65),
    SpawnZ: new Int32(0),
  });
  await writeFile(join(root, 'level.dat'), Buffer.concat([u32(10), u32(level.length), level]), {
    flag: 'wx',
  });
  const column = (x: number) => Buffer.concat([u32(x), u32(0)]);
  const floor = await persistent(['air', 'cobblestone', 'chest'], (x, y, z) =>
    y === 4 ? 1 : x === 12 && z === 3 && y === 5 ? 2 : 0,
  );
  const water = await persistent(['air', 'water'], (x, y, z) =>
    x === 4 && y === 4 && z === 7 ? 1 : 0,
  );
  const upper = await persistent(['air', 'cobblestone'], (_x, y) => (y === 0 ? 1 : 0));
  const chest = await nbt({
    id: 'Chest',
    x: new Int32(-4),
    y: new Int32(-11),
    z: new Int32(3),
    CustomName: 'QA chest',
  });
  const records = [
    [
      Buffer.concat([column(-1), Buffer.from([47, 255])]),
      Buffer.concat([Buffer.from([9, 2, 255]), floor, water]),
    ],
    [
      Buffer.concat([column(0), Buffer.from([47, 4])]),
      Buffer.concat([Buffer.from([9, 1, 4]), upper]),
    ],
    [Buffer.concat([column(-1), Buffer.from([49])]), chest],
    [Buffer.from('~local_player'), await nbt({ NameTag: 'QA player' })],
  ] as const;
  const batch = Buffer.concat([
    u32(10),
    u32(0),
    u32(records.length),
    ...records.flatMap(([key, value]) => [Buffer.from([1]), sized(key), sized(value)]),
  ]);
  await put('CURRENT', Buffer.from('MANIFEST-000001\n'));
  await put('MANIFEST-000001', wal(Buffer.from([2, 4, 9, 0, 3, 6, 4, 13])));
  await put('000004.log', wal(batch));
}
