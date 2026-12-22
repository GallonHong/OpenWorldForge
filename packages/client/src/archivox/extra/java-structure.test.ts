import { Float32, Int16, Int32, read, TAG, TAG_TYPE, write, type CompoundTag } from 'nbtify';
import { describe, expect, it } from 'vitest';
import { decodeExtra } from './index';

const listOf = <T>(type: number, values: T[]) => Object.assign(values, { [TAG_TYPE]: type });
const ints = (...values: number[]) =>
  listOf(
    TAG.INT,
    values.map((v) => new Int32(v)),
  );
const compounds = (...values: CompoundTag[]) => listOf(TAG.COMPOUND, values);

async function writeStructure(root: CompoundTag, compression: 'gzip' | null = 'gzip') {
  return write(root, { endian: 'big', compression, rootName: '' });
}

describe('Java Structure .nbt decode (M2)', () => {
  it('decodes gzip and raw big-endian NBT with typed block entities and warnings', async () => {
    const emptyIntList = listOf<Int32>(TAG.INT, []);
    const root: CompoundTag = {
      DataVersion: new Int32(3465),
      size: ints(4, 2, 3),
      palettes: listOf(TAG.LIST, [
        compounds(
          { Name: 'minecraft:chest', Properties: { facing: 'west' } },
          { Name: 'minecraft:structure_void' },
          { Name: 'minecraft:air' },
        ),
        compounds({ Name: 'minecraft:trapped_chest' }),
      ]),
      blocks: compounds(
        {
          state: new Int32(0),
          pos: ints(1, 1, 2),
          nbt: {
            id: 'minecraft:chest',
            TestShort: new Int16(256),
            TestLong: 9007199254740993n,
            TestFloat: new Float32(0.5),
            ByteArr: new Int8Array([-128, 0, 127]),
            IntArr: new Int32Array([-1, 42]),
            LongArr: new BigInt64Array([9007199254740993n]),
            EmptyInts: emptyIntList,
          },
        },
        { state: new Int32(1), pos: ints(0, 0, 0) },
        { state: new Int32(2), pos: ints(2, 0, 0) },
      ),
      entities: compounds({ pos: ints(0, 0, 0) }),
    };

    for (const compression of ['gzip', null] as const) {
      const doc = await decodeExtra('nbt', await writeStructure(root, compression));
      expect(doc.size).toEqual({ width: 4, height: 2, length: 3 });
      expect(doc.offset).toEqual([0, 0, 0]);
      expect(doc.dataVersion).toBe(3465);
      expect(doc.blocks).toHaveLength(2);
      expect(doc.blocks[0]!.state).toBe('minecraft:chest[facing=west]');
      expect(doc.blocks[1]!.state).toBe('minecraft:structure_void');
      expect(doc.warnings.some((w) => w.includes('其他 1 组'))).toBe(true);
      expect(doc.warnings.some((w) => w.includes('普通实体'))).toBe(true);
      expect(doc.warnings.some((w) => w.includes('缺省的 21 格'))).toBe(true);

      const { data } = await read(doc.blocks[0]!.entity!, { endian: 'big', rootName: true });
      const tag = data as CompoundTag;
      expect(tag.Id).toBe('minecraft:chest');
      expect([...(tag.Pos as Int32Array)]).toEqual([1, 1, 2]);
      const payload = tag.Data as CompoundTag;
      expect((payload.TestShort as Int16).valueOf()).toBe(256);
      expect(payload.TestLong).toBe(9007199254740993n);
      expect((payload.TestFloat as Float32).valueOf()).toBe(0.5);
      expect([...(payload.ByteArr as Int8Array)]).toEqual([-128, 0, 127]);
      expect([...(payload.IntArr as Int32Array)]).toEqual([-1, 42]);
      expect([...(payload.LongArr as BigInt64Array)]).toEqual([9007199254740993n]);
      expect((payload.EmptyInts as unknown as Record<symbol, number>)[TAG_TYPE]).toBe(TAG.INT);
    }
  });

  it('handles missing and negative DataVersion with warnings and rejects invalid DataVersion', async () => {
    const missing = await writeStructure({
      size: ints(1, 1, 1),
      palette: compounds({ Name: 'minecraft:stone' }),
      blocks: compounds({ state: new Int32(0), pos: ints(0, 0, 0) }),
    });
    const docMissing = await decodeExtra('nbt', missing);
    expect(docMissing.dataVersion).toBe(-1);
    expect(docMissing.warnings.some((w) => w.includes('未声明 Java 数据版本'))).toBe(true);

    const negative = await writeStructure({
      DataVersion: new Int32(-5),
      size: ints(1, 1, 1),
      palette: compounds({ Name: 'minecraft:stone' }),
      blocks: compounds({ state: new Int32(0), pos: ints(0, 0, 0) }),
    });
    const docNegative = await decodeExtra('nbt', negative);
    expect(docNegative.dataVersion).toBe(-5);
    expect(docNegative.warnings.some((w) => w.includes('未声明 Java 数据版本'))).toBe(true);

    const badDv = await writeStructure({
      DataVersion: '3465',
      size: ints(1, 1, 1),
      palette: compounds({ Name: 'minecraft:stone' }),
      blocks: compounds(),
    });
    await expect(decodeExtra('nbt', badDv)).rejects.toThrow(/DataVersion/);
  });

  it('rejects little-endian NBT, invalid palettes, duplicates, OOB, air entities, and truncation', async () => {
    const leBytes = await write(
      {
        DataVersion: new Int32(3465),
        size: ints(1, 1, 1),
        palette: compounds({ Name: 'minecraft:stone' }),
        blocks: compounds(),
      },
      { endian: 'little', compression: null, rootName: '' },
    );
    await expect(decodeExtra('nbt', leBytes)).rejects.toThrow();

    const bothPalettes = await writeStructure({
      size: ints(1, 1, 1),
      palette: compounds({ Name: 'minecraft:stone' }),
      palettes: listOf(TAG.LIST, [compounds({ Name: 'minecraft:stone' })]),
      blocks: compounds(),
    });
    await expect(decodeExtra('nbt', bothPalettes)).rejects.toThrow(/调色板无效/);

    const emptyPalettes = await writeStructure({
      size: ints(1, 1, 1),
      palettes: listOf(TAG.LIST, []),
      blocks: compounds(),
    });
    await expect(decodeExtra('nbt', emptyPalettes)).rejects.toThrow(/调色板无效/);

    const dupPos = await writeStructure({
      size: ints(2, 1, 1),
      palette: compounds({ Name: 'minecraft:stone' }),
      blocks: compounds(
        { state: new Int32(0), pos: ints(0, 0, 0) },
        { state: new Int32(0), pos: ints(0, 0, 0) },
      ),
    });
    await expect(decodeExtra('nbt', dupPos)).rejects.toThrow(/重复/);

    const oobPos = await writeStructure({
      size: ints(1, 1, 1),
      palette: compounds({ Name: 'minecraft:stone' }),
      blocks: compounds({ state: new Int32(0), pos: ints(1, 0, 0) }),
    });
    await expect(decodeExtra('nbt', oobPos)).rejects.toThrow(/超出建筑范围/);

    const badPaletteIdx = await writeStructure({
      size: ints(1, 1, 1),
      palette: compounds({ Name: 'minecraft:stone' }),
      blocks: compounds({ state: new Int32(5), pos: ints(0, 0, 0) }),
    });
    await expect(decodeExtra('nbt', badPaletteIdx)).rejects.toThrow(/调色板编号/);

    const airEntity = await writeStructure({
      size: ints(1, 1, 1),
      palette: compounds({ Name: 'minecraft:air' }),
      blocks: compounds({
        state: new Int32(0),
        pos: ints(0, 0, 0),
        nbt: { id: 'minecraft:chest' },
      }),
    });
    await expect(decodeExtra('nbt', airEntity)).rejects.toThrow(/空气格/);

    const validRaw = await writeStructure(
      {
        size: ints(1, 1, 1),
        palette: compounds({ Name: 'minecraft:stone' }),
        blocks: compounds({ state: new Int32(0), pos: ints(0, 0, 0) }),
      },
      null,
    );
    await expect(decodeExtra('nbt', validRaw.subarray(0, validRaw.length - 5))).rejects.toThrow();
  });
});
