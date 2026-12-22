import { createHash } from 'node:crypto';
import { Float32, Int16, Int32, read, TAG, TAG_TYPE, write, type CompoundTag } from 'nbtify';
import { describe, expect, it } from 'vitest';
import { createSchematic } from '../index';
import { decodeExtra, encodeExtra } from './index';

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

describe('Java Structure .nbt encode and round-trip (M3)', () => {
  it('round-trips states, local coordinates, typed block entities, and warns on offset/metadata loss', async () => {
    const emptyIntList = listOf<Int32>(TAG.INT, []);
    const document = {
      ...createSchematic({ width: 6, height: 3, length: 4 }),
      offset: [-9, 16, 42] as const,
      original: { Schematic: { Biomes: {}, Entities: [{ Id: 'minecraft:armor_stand' }] } },
    };
    const panelEntity = await write(
      {
        Id: 'create:copycat',
        Pos: new Int32Array([1, 1, 1]),
        Data: {
          Material: { Name: 'minecraft:spruce_log', Properties: { axis: 'z' } },
          Short: new Int16(-103),
          Float: new Float32(0.3),
          LargeSeed: 9007199254740993n,
          ByteArray: new Int8Array([-128, 0, 127]),
          IntArray: new Int32Array([-2147483648, 12, 2147483647]),
          LongArray: new BigInt64Array([-9007199254740993n, 9223372036854775807n]),
          Empty: emptyIntList,
          Label: '伪装板雪\0😀',
        },
      },
      { endian: 'big', rootName: '' },
    );
    const blocks = [
      {
        x: 5,
        y: 2,
        z: 0,
        state: 'create:copycat_panel[waterlogged=false,facing=east]',
        entity: panelEntity,
      },
      { x: 4, y: 2, z: 0, state: 'create:copycat_panel[facing=east,waterlogged=false]' },
    ];

    const first = await encodeExtra('nbt', document, blocks);
    expect(first.warnings.some((w) => w.includes('create'))).toBe(true);
    expect(first.warnings.some((w) => w.includes('源偏移'))).toBe(true);
    expect(first.warnings.some((w) => w.includes('1 个普通实体'))).toBe(true);
    expect(first.warnings.some((w) => w.includes('群系'))).toBe(true);

    const decoded = await decodeExtra('nbt', first.bytes);
    expect(decoded.offset).toEqual([0, 0, 0]);
    expect(decoded.size).toEqual(document.size);
    expect(decoded.blocks.map((b) => [b.x, b.y, b.z, b.state])).toEqual([
      [4, 2, 0, 'create:copycat_panel[facing=east,waterlogged=false]'],
      [5, 2, 0, 'create:copycat_panel[facing=east,waterlogged=false]'],
    ]);
    const { data: ent } = await read(decoded.blocks[1]!.entity!, { endian: 'big', rootName: true });
    expect([...((ent as CompoundTag).Pos as Int32Array)]).toEqual([5, 2, 0]);

    // Encode -> decode -> encode -> decode stability.
    const second = await encodeExtra('nbt', decoded, decoded.blocks);
    const redecoded = await decodeExtra('nbt', second.bytes);
    expect(redecoded.blocks).toEqual(decoded.blocks);
    expect(redecoded.size).toEqual(decoded.size);
    expect(redecoded.dataVersion).toBe(decoded.dataVersion);
  });

  it('handles sparse vs clearBeforePlace with structure_void, cave_air, and void_air', async () => {
    const doc = createSchematic({ width: 6, height: 1, length: 1 });
    const blocks = [
      { x: 0, y: 0, z: 0, state: 'minecraft:air' },
      { x: 2, y: 0, z: 0, state: 'minecraft:structure_void' },
      { x: 3, y: 0, z: 0, state: 'minecraft:cave_air' },
      { x: 4, y: 0, z: 0, state: 'minecraft:void_air' },
      { x: 5, y: 0, z: 0, state: 'minecraft:stone' },
    ];
    const sparse = await encodeExtra('nbt', doc, blocks);
    const sparseDoc = await decodeExtra('nbt', sparse.bytes);
    expect(sparseDoc.blocks.map((b) => [b.x, b.state])).toEqual([
      [3, 'minecraft:cave_air'],
      [4, 'minecraft:void_air'],
      [5, 'minecraft:stone'],
    ]);
    expect(sparse.warnings.some((w) => w.includes('1 个结构空位'))).toBe(true);

    const cleared = await encodeExtra('nbt', doc, blocks, { clearBeforePlace: true });
    expect(cleared.warnings.some((w) => w.includes('Create 创造模式'))).toBe(true);
    const { data } = await read(cleared.bytes, {
      endian: 'big',
      compression: 'gzip',
      rootName: '',
    });
    const tag = data as CompoundTag;
    const palette = tag.palette as CompoundTag[];
    const written = (tag.blocks as CompoundTag[]).map((entry) => [
      ((entry.pos as Int32[])[0] as Int32).valueOf(),
      palette[(entry.state as Int32).valueOf()]!.Name,
    ]);
    expect(written).toEqual([
      [0, 'minecraft:air'],
      [1, 'minecraft:air'],
      [3, 'minecraft:cave_air'],
      [4, 'minecraft:void_air'],
      [5, 'minecraft:stone'],
    ]);

    const empty = await encodeExtra('nbt', doc, []);
    expect(empty.warnings.some((w) => w.includes('没有可放置的方块'))).toBe(true);
  });

  it('preserves DataVersion, warns on >48 size and >256KB upload, and enforces entity budgets', async () => {
    const size = { width: 60, height: 3, length: 2 };
    const blocks = [{ x: 59, y: 2, z: 1, state: 'minecraft:pale_oak_planks' }];

    const newer = await encodeExtra('nbt', createSchematic(size, 4189), blocks);
    expect(newer.warnings.some((w) => w.includes('48 格'))).toBe(true);
    expect(newer.warnings.some((w) => w.includes('4189'))).toBe(true);
    expect((await decodeExtra('nbt', newer.bytes)).dataVersion).toBe(4189);

    const older = await encodeExtra('nbt', createSchematic(size, 3105), blocks);
    expect(older.warnings.some((w) => w.includes('3105'))).toBe(true);
    expect((await decodeExtra('nbt', older.bytes)).dataVersion).toBe(3105);

    const unknown = await encodeExtra('nbt', createSchematic(size, -1), blocks);
    expect(unknown.warnings.some((w) => w.includes('版本未知'))).toBe(true);
    expect((await decodeExtra('nbt', unknown.bytes)).dataVersion).toBe(3465);

    await expect(
      encodeExtra('nbt', createSchematic({ width: 2, height: 1, length: 1 }), [
        { x: 0, y: 0, z: 0, state: 'minecraft:structure_void', entity: new Uint8Array() },
      ]),
    ).rejects.toThrow(/不能包含方块实体/);

    await expect(
      encodeExtra('nbt', createSchematic({ width: 56, height: 56, length: 56 }), [], {
        clearBeforePlace: true,
      }),
    ).rejects.toThrow(/NBT 条目/);

    const payload = createHash('shake256', { outputLength: 260_000 })
      .update('owf-create-upload')
      .digest();
    const bigEntity = await write(
      { Id: 'create:copycat', Pos: new Int32Array([1, 1, 1]), Data: { payload } },
      { endian: 'big', rootName: '' },
    );
    const large = await encodeExtra('nbt', createSchematic(size), [
      { x: 1, y: 1, z: 1, state: 'create:copycat_panel', entity: bigEntity },
    ]);
    expect(large.bytes.byteLength).toBeGreaterThan(256_000);
    expect(large.warnings.some((w) => w.includes('256 KB'))).toBe(true);

    const hugeEntity = await write(
      {
        Id: 'test:block',
        Pos: new Int32Array(3),
        Data: { Payload: new Int8Array(17 * 1024 * 1024) },
      },
      { endian: 'big', compression: 'gzip', rootName: '' },
    );
    const hugeBlock = { x: 0, y: 0, z: 0, state: 'test:block', entity: hugeEntity };
    await expect(
      encodeExtra('nbt', createSchematic({ width: 2, height: 1, length: 1 }), [
        hugeBlock,
        { ...hugeBlock, x: 1 },
      ]),
    ).rejects.toThrow(/Uncompressed schematic NBT exceeds the 32 MiB/);
  });
});
