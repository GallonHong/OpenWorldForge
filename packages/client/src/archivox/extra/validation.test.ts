import { gzipSync } from 'node:zlib';
import { Int32, TAG, TAG_TYPE, write, type CompoundTag } from 'nbtify';
import { describe, expect, it } from 'vitest';
import { createSchematic } from '../index';
import { decodeExtra, encodeExtra, type ExtraFormat } from './index';

const listOf = <T>(type: number, values: T[]) => Object.assign(values, { [TAG_TYPE]: type });
const ints = (...values: number[]) =>
  listOf(
    TAG.INT,
    values.map((v) => new Int32(v)),
  );
const compounds = (...values: CompoundTag[]) => listOf(TAG.COMPOUND, values);
const vec = (x: number, y: number, z: number): CompoundTag => ({
  x: new Int32(x),
  y: new Int32(y),
  z: new Int32(z),
});

function buildRawCompoundWithDuplicateKey(): Uint8Array {
  // Root TAG_Compound("") { TAG_Int("a") = 1, TAG_Int("a") = 2, TAG_End }
  return new Uint8Array([10, 0, 0, 3, 0, 1, 0x61, 0, 0, 0, 1, 3, 0, 1, 0x61, 0, 0, 0, 2, 0]);
}

function buildRawCompoundWithProtoKey(): Uint8Array {
  const key = new TextEncoder().encode('__proto__');
  return new Uint8Array([10, 0, 0, 3, 0, key.length, ...key, 0, 0, 0, 1, 0]);
}

function buildDeeplyNestedCompound(depth: number): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < depth; i++) {
    out.push(10, 0, 1, 0x61); // TAG_Compound("a")
  }
  for (let i = 0; i < depth; i++) {
    out.push(0); // TAG_End
  }
  return new Uint8Array(out);
}

describe('Read-only inputs, diagnostics, limits, and fault tolerance (M6)', () => {
  it('rejects unknown format names on both decode and encode', async () => {
    const doc = createSchematic({ width: 1, height: 1, length: 1 });
    await expect(decodeExtra('schem' as ExtraFormat, new Uint8Array([1]))).rejects.toThrow(
      /不支持的附加蓝图格式/,
    );
    await expect(encodeExtra('mcstructure' as ExtraFormat, doc, [])).rejects.toThrow(
      /不支持的附加蓝图格式/,
    );
  });

  it('never mutates caller bytes, document, blocks, entity, or options', async () => {
    const entity = await write(
      { Id: 'minecraft:chest', Pos: new Int32Array([0, 0, 0]), Data: { Flag: new Int32(1) } },
      { endian: 'big', rootName: '' },
    );
    const entitySnap = entity.slice();
    const doc = {
      ...createSchematic({ width: 3, height: 2, length: 2 }),
      title: 'ImmutCheck',
      offset: [-2, 1, -3] as const,
      regions: [{ name: 'ImmutCheck', position: [-2, 1, -3] as const, size: [3, 2, 2] as const }],
    };
    const docSnap = structuredClone(doc);
    const blocks = [
      { x: 0, y: 0, z: 0, state: 'minecraft:chest[facing=north]', entity },
      { x: 2, y: 1, z: 1, state: 'minecraft:oak_slab[type=top,waterlogged=true]' },
    ];
    const blocksSnap = structuredClone(blocks);
    const options = { title: 'CustomTitle' };
    const optionsSnap = structuredClone(options);

    for (const fmt of ['nbt', 'litematic'] as const) {
      const encoded = await encodeExtra(fmt, doc, blocks, options);
      const bytesSnap = encoded.bytes.slice();
      await decodeExtra(fmt, encoded.bytes);
      expect(encoded.bytes).toEqual(bytesSnap);
      expect(doc).toEqual(docSnap);
      expect(blocks).toEqual(blocksSnap);
      expect(entity).toEqual(entitySnap);
      expect(options).toEqual(optionsSnap);
    }

    // Even on error path inputs remain untouched.
    const dupBlocks = [blocks[0]!, { ...blocks[0]! }];
    const dupSnap = structuredClone(dupBlocks);
    await expect(encodeExtra('nbt', doc, dupBlocks, options)).rejects.toThrow(/重复/);
    expect(dupBlocks).toEqual(dupSnap);
    expect(doc).toEqual(docSnap);
  });

  it('rejects duplicate coordinates, out-of-bounds, corrupted bitstreams, and excessive volume', async () => {
    const doc = createSchematic({ width: 2, height: 1, length: 1 });
    const stone = { x: 0, y: 0, z: 0, state: 'minecraft:stone' };
    await expect(encodeExtra('nbt', doc, [stone, stone])).rejects.toThrow(/重复/);
    await expect(encodeExtra('litematic', doc, [{ ...stone, x: 2 }])).rejects.toThrow(
      /超出建筑范围/,
    );

    // Wrong BlockStates word count.
    const badWordLen = await write(
      {
        Version: new Int32(6),
        MinecraftDataVersion: new Int32(3465),
        Regions: {
          R: {
            Position: vec(0, 0, 0),
            Size: vec(4, 1, 1),
            BlockStatePalette: compounds({ Name: 'minecraft:air' }, { Name: 'minecraft:stone' }),
            BlockStates: new BigInt64Array(2),
          },
        },
      },
      { endian: 'big', compression: 'gzip', rootName: '' },
    );
    await expect(decodeExtra('litematic', badWordLen)).rejects.toThrow(/长度/);

    // Out-of-range palette index in packed bitstream.
    const badIdx = await write(
      {
        Version: new Int32(6),
        MinecraftDataVersion: new Int32(3465),
        Regions: {
          R: {
            Position: vec(0, 0, 0),
            Size: vec(1, 1, 1),
            BlockStatePalette: compounds({ Name: 'minecraft:air' }, { Name: 'minecraft:stone' }),
            BlockStates: new BigInt64Array([3n]),
          },
        },
      },
      { endian: 'big', compression: 'gzip', rootName: '' },
    );
    await expect(decodeExtra('litematic', badIdx)).rejects.toThrow(/调色板编号/);

    // Excessive volume (> 1,000,000 cells).
    const huge = await write(
      {
        DataVersion: new Int32(3465),
        size: ints(101, 100, 100),
        palette: compounds({ Name: 'minecraft:air' }),
        blocks: compounds(),
      },
      { endian: 'big', compression: 'gzip', rootName: '' },
    );
    await expect(decodeExtra('nbt', huge)).rejects.toThrow(/100 万格/);
  });

  it('rejects deep nesting, duplicate keys, __proto__, trailing bytes, truncation, and gzip bombs', async () => {
    await expect(decodeExtra('nbt', buildDeeplyNestedCompound(130))).rejects.toThrow(
      /nesting limit/,
    );
    await expect(decodeExtra('nbt', buildRawCompoundWithDuplicateKey())).rejects.toThrow(
      /Duplicate NBT compound field/,
    );
    await expect(decodeExtra('nbt', buildRawCompoundWithProtoKey())).rejects.toThrow(/__proto__/);

    const validRaw = await write(
      {
        DataVersion: new Int32(3465),
        size: ints(1, 1, 1),
        palette: compounds({ Name: 'minecraft:stone' }),
        blocks: compounds(),
      },
      { endian: 'big', compression: null, rootName: '' },
    );
    const trailing = new Uint8Array(validRaw.length + 1);
    trailing.set(validRaw, 0);
    trailing[validRaw.length] = 0x42;
    await expect(decodeExtra('nbt', trailing)).rejects.toThrow(/Unexpected data/);
    await expect(decodeExtra('nbt', validRaw.subarray(0, 4))).rejects.toThrow(/Unexpected end/);

    // Gzip bomb expanding to > 32 MiB.
    const bomb = gzipSync(new Uint8Array(33 * 1024 * 1024));
    expect(bomb.byteLength).toBeLessThan(1024 * 1024);
    await expect(decodeExtra('nbt', bomb)).rejects.toThrow(/32 MiB/);
    await expect(decodeExtra('litematic', bomb)).rejects.toThrow(/32 MiB/);
  });
});
