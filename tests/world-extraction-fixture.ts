import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  Int8,
  Int32,
  write,
  type CompoundTag,
} from '../packages/client/node_modules/nbtify/dist/index.js';

// W05. Four adjacent Anvil chunks, each in a separate region file.
// Select [-2,64,510]..[2,65,514] and remove the lamp at [0,65,512].
export async function writeExtractionFixture(
  root: string,
  changed = false,
  probe: boolean | 'linked' = false,
) {
  await mkdir(root);
  await mkdir(join(root, 'region'));
  const version = new Int32(3465);
  const level = await write(
    {
      Data: {
        DataVersion: version,
        Version: { Id: version, Name: '1.20.1' },
        LevelName: 'OWF Harbor',
        SpawnX: new Int32(0),
        SpawnY: new Int32(66),
        SpawnZ: new Int32(512),
      },
    },
    { endian: 'big', rootName: '', compression: 'gzip' },
  );
  await writeFile(join(root, 'level.dat'), level, { flag: 'wx' });
  for (const [cx, cz, id] of [
    [-1, 31, 'chest'],
    [0, 31, 'oak_sign'],
    [-1, 32, 'oak_stairs'],
    [0, 32, 'lantern'],
  ] as const) {
    const x = cx < 0 ? 15 : 0,
      z = cz === 31 ? 15 : 0;
    const words = new BigInt64Array(256);
    words.fill(0x1111111111111111n, 0, 16);
    words[16 + z] = 2n << BigInt(4 * x);
    if (changed && id === 'chest') words[15] = 0n;
    const block: CompoundTag = { Name: 'minecraft:' + id };
    if (id === 'oak_stairs')
      block.Properties = {
        waterlogged: 'true',
        half: 'bottom',
        shape: 'straight',
        facing: 'north',
      };
    if (id === 'chest')
      block.Properties = { type: 'single', facing: 'south', waterlogged: 'false' };
    if (id === 'oak_sign') block.Properties = { rotation: '0', waterlogged: 'false' };
    const entities: CompoundTag[] = [];
    if (cz === 31) {
      const entity: CompoundTag = {
        id: cx < 0 ? 'minecraft:chest' : 'minecraft:sign',
        x: new Int32(cx),
        y: new Int32(65),
        z: new Int32(511),
      };
      if (cx < 0) entity.Items = [{ Slot: new Int8(0), Count: new Int8(3), id: 'minecraft:stone' }];
      else
        entity.front_text = {
          messages: ['"Harbor"', '""', '""', '""'],
          color: 'black',
          has_glowing_text: new Int8(0),
        };
      entities.push(entity);
    }
    if (probe === 'linked') {
      // Two separate walkable buildings across four regions. Only the elevated
      // path physically joins them. No declared ownership or seed labels.
      words.fill(0n);
      entities.length = 0;
      for (let dz = 0; dz < 16; dz++)
        for (let dx = 0; dx < 16; dx++) {
          const wx = cx * 16 + dx,
            wz = cz * 16 + dz - 512;
          for (let y = 2; y <= 9; y++) {
            const wing = (a: number, b: number) =>
              wx >= a &&
              wx <= b &&
              wz >= -6 &&
              wz <= 6 &&
              !(wx === a + 3 && wz === -6 && (y === 3 || y === 4)) &&
              (wx === a || wx === b || wz === -6 || wz === 6 || y === 2 || y === 9);
            if (
              wing(-13, -5) ||
              wing(4, 12) ||
              (wx > -5 && wx < 4 && wz >= 0 && wz <= 1 && y === 7)
            )
              words[16 * y + dz] = words[16 * y + dz]! | (1n << BigInt(dx * 4));
          }
        }
    } else if (probe) {
      // A supported 9×9 shell across four region seams and one unrelated
      // chest with no entity payload in the outer margin at (-6,73,506).
      words.fill(0n);
      words.fill(0x1111111111111111n, 8 * 16, 9 * 16);
      entities.length = 0;
      for (let dz = 0; dz < 16; dz++)
        for (let dx = 0; dx < 16; dx++) {
          const u = cx * 16 + dx,
            v = cz * 16 + dz - 512;
          const extent = Math.max(Math.abs(u), Math.abs(v));
          for (let y = 9; y <= 13; y++) {
            const roof = y === 13 && extent <= 4;
            const wall = extent === 4 && !(v === -4 && u === 0 && y <= 10);
            const catalog = roof || wall ? 2 : u === -6 && v === -6 && y === 9 ? 3 : 0;
            if (catalog)
              words[y * 16 + dz] = words[y * 16 + dz]! | (BigInt(catalog) << BigInt(dx * 4));
          }
        }
    }
    const chunk = await write(
      {
        DataVersion: version,
        Status: 'minecraft:full',
        xPos: new Int32(cx),
        zPos: new Int32(cz),
        sections: [
          {
            Y: new Int8(4),
            block_states: {
              palette: probe
                ? [
                    { Name: 'minecraft:air' },
                    { Name: 'minecraft:stone' },
                    { Name: 'minecraft:oak_planks' },
                    {
                      Name: 'minecraft:chest',
                      Properties: { type: 'single', facing: 'south', waterlogged: 'false' },
                    },
                  ]
                : [{ Name: 'minecraft:air' }, { Name: 'minecraft:stone' }, block],
              data: words,
            },
          },
        ],
        block_entities: entities,
      },
      { rootName: '', endian: 'big', compression: null },
    );
    if (chunk.length + 5 > 4096) throw new Error('W05 fixture exceeded one sector');
    const buffer = Buffer.alloc(12288);
    buffer.writeUInt32BE(513, 4 * ((cx & 31) + 32 * (cz & 31)));
    buffer.writeUInt32BE(chunk.length + 1, 8192);
    buffer[8196] = 3;
    buffer.set(chunk, 8197);
    await writeFile(
      join(root, 'region', 'r.' + Math.floor(cx / 32) + '.' + Math.floor(cz / 32) + '.mca'),
      buffer,
      { flag: 'wx' },
    );
  }
  return { root };
}
