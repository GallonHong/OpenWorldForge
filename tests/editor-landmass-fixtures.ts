import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Int8, Int32, write } from '../packages/client/node_modules/nbtify/dist/index.js';
import { nbt, persistent, sized, u32, wal } from './world-export-fixtures';

// Two disjoint 3×3 visits plus a one-chunk sideways look at the western
// site, cutting its canopy at the window edge. One section at Y=64–79
// contains both the support and the unobstructed edit envelope.
const names = ['air', 'stone', 'oak_planks', 'cobblestone'];
function block(x: number, y: number, z: number) {
  if (x >= 20 && x <= 24 && z >= 14 && z <= 21 && (y === 68 || y === 69)) return 0;
  if (x >= -13 && x <= -9 && z >= -13 && z <= -9) {
    if (y >= 68 && y <= 70) return 3;
    if (
      y === 75 ||
      (y > 70 &&
        y < 75 &&
        (x === -13 || x === -9 || z === -13 || z === -9) &&
        !(z === -9 && x === -11 && y <= 72))
    )
      return 2;
  }
  return y <= 70 ? 1 : 0;
}
export async function landmassFixture(
  root: string,
  bedrock: boolean,
  variant?: { names: string[]; block: typeof block; name: string },
) {
  const palette = variant?.names ?? names;
  const sample = variant?.block ?? block;
  await mkdir(root);
  const target = join(root, bedrock ? 'db' : 'region');
  await mkdir(target);
  const file = (path: string, data: Uint8Array) =>
    writeFile(join(target, path), data, { flag: 'wx' });
  const common = {
    SpawnX: new Int32(0),
    SpawnY: new Int32(71),
    SpawnZ: new Int32(0),
    LevelName: variant?.name ?? 'OWF Ridge Lab',
  };
  const DataVersion = new Int32(3465);
  const level = bedrock
    ? await nbt({ ...common, StorageVersion: new Int32(10) })
    : await write(
        { Data: { ...common, DataVersion, Version: { Id: DataVersion, Name: '1.20.1' } } },
        { endian: 'big', compression: 'gzip', rootName: '' },
      );
  await writeFile(
    join(root, 'level.dat'),
    bedrock ? Buffer.concat([u32(10), u32(level.length), level]) : level,
    { flag: 'wx' },
  );
  const regions = new Map<string, Buffer[]>(),
    rows: Buffer[] = [];
  for (const center of [0, 8])
    for (let x = center - 1; x <= center + (center === 0 ? 2 : 1); x++)
      for (let z = -1; z <= 1; z++) {
        const read = (a: number, b: number, c: number) => sample(x * 16 + a, 64 + b, z * 16 + c);
        if (bedrock) {
          const key = Buffer.concat([u32(x), u32(z), Buffer.from([47, 4])]);
          const body = Buffer.concat([Buffer.from([9, 1, 4]), await persistent(palette, read)]);
          rows.push(Buffer.concat([Buffer.from([1]), sized(key), sized(body)]));
          continue;
        }
        const data = new BigInt64Array(256);
        for (let b = 0; b < 16; b++)
          for (let c = 0; c < 16; c++)
            for (let a = 0; a < 16; a++) {
              const index = b * 16 + c;
              data[index] = data[index]! | (BigInt(read(a, b, c)) << BigInt(4 * a));
            }
        const payload = await write(
          {
            DataVersion,
            Status: 'minecraft:full',
            xPos: new Int32(x),
            zPos: new Int32(z),
            sections: [
              {
                Y: new Int8(4),
                block_states: { palette: palette.map((n) => ({ Name: 'minecraft:' + n })), data },
              },
            ],
            block_entities: [],
          },
          { endian: 'big', compression: 'deflate', rootName: '' },
        );
        if (payload.length > 4091) throw Error('Landmass fixture exceeded one sector');
        const path = 'r.' + Math.floor(x / 32) + '.' + Math.floor(z / 32) + '.mca';
        const list = regions.get(path) ?? [Buffer.alloc(8192)];
        list[0]!.writeUInt32BE((list.length + 1) * 256 + 1, 4 * ((x & 31) + 32 * (z & 31)));
        const slot = Buffer.alloc(4096);
        slot.writeUInt32BE(payload.length + 1);
        slot[4] = 2;
        slot.set(payload, 5);
        list.push(slot);
        regions.set(path, list);
      }
  for (const [path, buffers] of regions) await file(path, Buffer.concat(buffers));
  if (bedrock) {
    await file('CURRENT', Buffer.from('MANIFEST-000001\n'));
    await file('MANIFEST-000001', wal(Buffer.from([2, 4, 9, 0, 3, 6, 4, 13])));
    await file('000004.log', wal(Buffer.concat([u32(10), u32(0), u32(rows.length), ...rows])));
  }
}
