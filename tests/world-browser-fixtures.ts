import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  Int8,
  Int32,
  read,
  write,
  type CompoundTag,
} from '../packages/client/node_modules/nbtify/dist/index.js';
import { regionFixture } from './voxel-inputs';

// Rows run north to south (Z), columns west to east (X).
const seams = [-1, 0, 511, 512];
const markers = [
  ['gold_block', 'oak_planks', 'blue_wool', 'bricks'],
  ['cobblestone', 'diamond_block', 'red_wool', 'sandstone'],
  ['iron_block', 'deepslate_bricks', 'emerald_block', 'white_wool'],
  ['obsidian', 'lapis_block', 'prismarine', 'redstone_block'],
];
export function fixtureBlock(x: number, z: number) {
  return 'minecraft:' + (markers[seams.indexOf(z)]?.[seams.indexOf(x)] ?? 'stone');
}
export const fixtureSurfaceY = 64;
const sector = 4096;
const dataVersion = new Int32(3465);

async function templates() {
  const source = regionFixture();
  const payload = source.subarray(8197, 8196 + source.readUInt32BE(8192));
  const { data } = await read(payload, {
    endian: 'big',
    compression: 'deflate',
    rootName: true,
    bedrockLevel: false,
  });
  const section = ((data as CompoundTag).sections as CompoundTag[])[0]!;
  const states = section.block_states as CompoundTag;
  const palette = states.palette as CompoundTag[];
  const sheet = states.data as BigInt64Array;
  // Reuse the existing test's 16 × 1 × 16 sheet. Move it from local Y=3 to Y=0 in section 4.
  section.Y = new Int8(fixtureSurfaceY / 16);
  sheet.copyWithin(0, 48, 64);
  sheet.fill(0n, 16);
  async function encode() {
    const chunk = Buffer.from(
      await write(
        { ...data, DataVersion: dataVersion, Status: 'minecraft:full' },
        { compression: null, endian: 'big', rootName: '' },
      ),
    );
    if (chunk.length + 5 > sector) throw new Error('Fixture exceeded one Anvil sector');
    const record = Buffer.alloc(5 + chunk.length);
    record.writeUInt32BE(chunk.length + 1, 0);
    record[4] = 3; // Standard uncompressed Anvil payload. No compressed-byte patching.
    chunk.copy(record, 5);
    function position(name: string) {
      const tag = Buffer.from('\x03\x00\x04' + name);
      const start = record.indexOf(tag);
      if (start === -1 || record.lastIndexOf(tag) !== start)
        throw new Error('Fixture coordinate tag changed');
      return start + tag.length;
    }
    return { record, x: position('xPos'), z: position('zPos') };
  }
  const plain = await encode();
  const marked = new Map<string, typeof plain>();
  for (const z of seams)
    for (const x of seams) {
      const cx = Math.floor(x / 16),
        cz = Math.floor(z / 16);
      const row = z - 16 * cz,
        shift = BigInt(4 * (x - 16 * cx));
      const before = sheet[row]!;
      sheet[row] = (before & ~(15n << shift)) | (2n << shift);
      palette.push({ Name: fixtureBlock(x, z) });
      marked.set(cx + ',' + cz, await encode());
      palette.pop();
      sheet[row] = before;
    }
  return { plain, marked };
}

/** Create a new Java read-only benchmark input. The caller owns the parent directory.
 * A pre-existing destination fails before any data is written. */
export async function writeWorldFixture(root: string, side: 1024 | 4096) {
  if (side !== 1024 && side !== 4096) throw new Error('Expected 1024 or 4096 blocks');
  await mkdir(root);
  const directory = join(root, 'region');
  await mkdir(directory);
  const { plain, marked } = await templates();
  const level = await write(
    {
      Data: {
        DataVersion: dataVersion,
        Version: { Id: dataVersion, Name: '1.20.1' },
        LevelName: 'OWF W04 ' + side,
        SpawnX: new Int32(0),
        SpawnY: new Int32(fixtureSurfaceY + 1),
        SpawnZ: new Int32(0),
      },
    },
    { endian: 'big', compression: 'gzip', rootName: '' },
  );
  await writeFile(join(root, 'level.dat'), level, { flag: 'wx' });
  const count = side / 512,
    rx0 = side === 1024 ? -1 : -2,
    rz0 = -count / 2;
  // One reusable region buffer, including the location and timestamp sectors.
  const buffer = Buffer.alloc((1024 + 2) * sector);
  for (let slot = 0; slot < 1024; slot++) buffer.writeUInt32BE((slot + 2) * 256 + 1, slot * 4);
  for (let rz = rz0; rz < rz0 + count; rz++)
    for (let rx = rx0; rx < rx0 + count; rx++) {
      buffer.fill(0, 2 * sector);
      for (let slot = 0; slot < 1024; slot++) {
        const cx = rx * 32 + (slot % 32),
          cz = rz * 32 + Math.floor(slot / 32);
        const template = marked.get(cx + ',' + cz) ?? plain;
        const offset = (slot + 2) * sector;
        template.record.copy(buffer, offset);
        buffer.writeInt32BE(cx, offset + template.x);
        buffer.writeInt32BE(cz, offset + template.z);
      }
      await writeFile(join(directory, `r.${rx}.${rz}.mca`), buffer, { flag: 'wx' });
    }
  return {
    root,
    side,
    regions: count * count,
    chunks: count * count * 1024,
    bytes: level.length + count * count * buffer.length,
  };
}
