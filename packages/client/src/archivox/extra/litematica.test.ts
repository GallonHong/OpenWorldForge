import { Int16, Int32, read, TAG, TAG_TYPE, write, type CompoundTag } from 'nbtify';
import { describe, expect, it } from 'vitest';
import { createSchematic } from '../index';
import { decodeExtra, encodeExtra } from './index';

const listOf = <T>(type: number, values: T[]) => Object.assign(values, { [TAG_TYPE]: type });
const compounds = (...values: CompoundTag[]) => listOf(TAG.COMPOUND, values);
const vec = (x: number, y: number, z: number): CompoundTag => ({
  x: new Int32(x),
  y: new Int32(y),
  z: new Int32(z),
});

function packWords(ids: readonly number[], paletteSize: number): BigInt64Array {
  const bits = Math.max(2, Math.ceil(Math.log2(paletteSize)));
  const words = new BigInt64Array(Math.ceil((bits * ids.length) / 64));
  for (let i = 0; i < ids.length; i++) {
    const bit = i * bits;
    const word = Math.floor(bit / 64);
    const offset = bit % 64;
    words[word] = (words[word] ?? 0n) | (BigInt(ids[i]!) << BigInt(offset));
    if (offset + bits > 64) {
      words[word + 1] = (words[word + 1] ?? 0n) | (BigInt(ids[i]!) >> BigInt(64 - offset));
    }
  }
  return words;
}

async function writeLitematic(root: CompoundTag): Promise<Uint8Array> {
  return write(root, { endian: 'big', compression: 'gzip', rootName: '' });
}

describe('Litematica .litematic decode (M4)', () => {
  it('decodes multi-region signed axes, negative origins, empty region, tile entities, and metadata warnings', async () => {
    // Region "Beta" has negative X and Z sizes from origin [-2, 1, 3] covering x:-4..-2, y:1..2, z:2..3 (3x2x2 = 12).
    // Region "Alpha" is empty (all air) at [2, 0, -1] size [2, 1, 1].
    // Overall min = [-4, 0, -1], max = [3, 2, 3], size = 8x3x5.
    const betaIds = new Array<number>(12).fill(0);
    betaIds[0] = 1; // local (0,0,0) -> doc (-4 - (-4), 1 - 0, 2 - (-1)) = (0, 1, 3)
    betaIds[11] = 2; // local (2,1,1) -> doc (2, 2, 4)

    const bytes = await writeLitematic({
      Version: new Int32(6),
      MinecraftDataVersion: new Int32(3465),
      Metadata: { Name: 'SignedDemo' },
      Regions: {
        Beta: {
          Position: vec(-2, 1, 3),
          Size: vec(-3, 2, -2),
          BlockStatePalette: compounds(
            { Name: 'minecraft:air' },
            { Name: 'minecraft:chest', Properties: { facing: 'east' } },
            { Name: 'minecraft:oak_stairs', Properties: { facing: 'north', half: 'top' } },
          ),
          BlockStates: packWords(betaIds, 3),
          TileEntities: compounds({
            id: 'minecraft:chest',
            x: new Int32(0),
            y: new Int32(0),
            z: new Int32(0),
            CustomShort: new Int16(7),
            CustomLong: 9007199254740993n,
          }),
          Entities: compounds({ id: 'minecraft:armor_stand' }),
          PendingBlockTicks: compounds({ i: 'minecraft:water' }),
          PendingFluidTicks: compounds({ i: 'minecraft:lava' }),
        },
        Alpha: {
          Position: vec(2, 0, -1),
          Size: vec(2, 1, 1),
          BlockStatePalette: compounds({ Name: 'minecraft:air' }),
          BlockStates: packWords([0, 0], 1),
          TileEntities: compounds(),
        },
      },
    });

    const doc = await decodeExtra('litematic', bytes);
    expect(doc.title).toBe('SignedDemo');
    expect(doc.offset).toEqual([-4, 0, -1]);
    expect(doc.size).toEqual({ width: 8, height: 3, length: 5 });
    expect(doc.regions?.map((r) => [r.name, r.position, r.size])).toEqual([
      ['Alpha', [2, 0, -1], [2, 1, 1]],
      ['Beta', [-2, 1, 3], [-3, 2, -2]],
    ]);
    expect(doc.blocks.map((b) => [b.x, b.y, b.z, b.state])).toEqual([
      [0, 1, 3, 'minecraft:chest[facing=east]'],
      [2, 2, 4, 'minecraft:oak_stairs[facing=north,half=top]'],
    ]);
    const { data } = await read(doc.blocks[0]!.entity!, { endian: 'big', rootName: true });
    const ent = data as CompoundTag;
    expect([...(ent.Pos as Int32Array)]).toEqual([0, 1, 3]);
    expect(((ent.Data as CompoundTag).CustomShort as Int16).valueOf()).toBe(7);
    expect((ent.Data as CompoundTag).CustomLong).toBe(9007199254740993n);
    expect(doc.warnings.some((w) => w.includes('1 个普通实体'))).toBe(true);
    expect(doc.warnings.some((w) => w.includes('2 个计划'))).toBe(true);
  });

  it('unpacks cross-64-bit-word bit widths (2, 3, 5, 7, 9 bits) accurately', async () => {
    for (const [paletteLen, volume] of [
      [3, 33], // 2 bits
      [5, 25], // 3 bits (spans word boundary at index 21)
      [17, 17], // 5 bits (spans word boundary at index 12)
      [65, 13], // 7 bits (spans word boundary at index 9)
      [257, 11], // 9 bits (spans word boundary at index 7)
    ] as const) {
      const palette = Array.from({ length: paletteLen }, (_, i) => ({
        Name: i === 0 ? 'minecraft:air' : `test:b${i}`,
      }));
      const ids = Array.from({ length: volume }, (_, i) =>
        i % paletteLen === 0 ? 1 : i % paletteLen,
      );
      const bytes = await writeLitematic({
        Version: new Int32(6),
        MinecraftDataVersion: new Int32(3465),
        Regions: {
          Main: {
            Position: vec(0, 0, 0),
            Size: vec(volume, 1, 1),
            BlockStatePalette: compounds(...palette),
            BlockStates: packWords(ids, paletteLen),
          },
        },
      });
      const doc = await decodeExtra('litematic', bytes);
      expect(doc.blocks.map((b) => [b.x, b.state])).toEqual(ids.map((id, x) => [x, `test:b${id}`]));
    }
  });

  it('resolves overlapping regions deterministically by name with overlap/conflict warnings', async () => {
    const bytes = await writeLitematic({
      Version: new Int32(6),
      MinecraftDataVersion: new Int32(3465),
      Regions: {
        Zeta: {
          Position: vec(0, 0, 0),
          Size: vec(2, 1, 1),
          BlockStatePalette: compounds({ Name: 'minecraft:air' }, { Name: 'minecraft:stone' }),
          BlockStates: packWords([1, 1], 2),
        },
        Alpha: {
          Position: vec(0, 0, 0),
          Size: vec(2, 1, 1),
          BlockStatePalette: compounds(
            { Name: 'minecraft:air' },
            { Name: 'minecraft:bricks' },
            { Name: 'minecraft:structure_void' },
          ),
          BlockStates: packWords([1, 2], 3),
        },
      },
    });
    const doc = await decodeExtra('litematic', bytes);
    expect(doc.blocks.map((b) => b.state)).toEqual(['minecraft:bricks', 'minecraft:stone']);
    expect(
      doc.warnings.some((w) => w.includes('2 次重叠') && w.includes('1 次方块或实体冲突')),
    ).toBe(true);
  });

  it('rejects unsupported version, empty regions, and invalid tile entities', async () => {
    const badVer = await writeLitematic({
      Version: new Int32(3),
      Regions: {
        R: {
          Position: vec(0, 0, 0),
          Size: vec(1, 1, 1),
          BlockStatePalette: compounds({ Name: 'minecraft:air' }),
          BlockStates: packWords([0], 1),
        },
      },
    });
    await expect(decodeExtra('litematic', badVer)).rejects.toThrow(/v4–v7/);

    const noRegions = await writeLitematic({
      Version: new Int32(6),
      Regions: {},
    });
    await expect(decodeExtra('litematic', noRegions)).rejects.toThrow(/1 至 1,024/);

    const airTile = await writeLitematic({
      Version: new Int32(6),
      Regions: {
        R: {
          Position: vec(0, 0, 0),
          Size: vec(1, 1, 1),
          BlockStatePalette: compounds({ Name: 'minecraft:air' }),
          BlockStates: packWords([0], 1),
          TileEntities: compounds({
            id: 'minecraft:chest',
            x: new Int32(0),
            y: new Int32(0),
            z: new Int32(0),
          }),
        },
      },
    });
    await expect(decodeExtra('litematic', airTile)).rejects.toThrow(/空气格/);
  });
});

describe('Litematica .litematic encode and round-trip (M5)', () => {
  it('round-trips non-overlapping signed regions, negative offsets, and typed tile entities', async () => {
    const chestEntity = await write(
      {
        Id: 'minecraft:chest',
        Pos: new Int32Array([0, 1, 3]),
        Data: {
          Note: new Int16(42),
          LongId: 9007199254740993n,
          Raw: new Int8Array([1, -128]),
        },
      },
      { endian: 'big', rootName: '' },
    );
    const doc = {
      ...createSchematic({ width: 8, height: 3, length: 5 }),
      title: 'MultiSigned',
      offset: [-4, 0, -1] as const,
      regions: [
        { name: 'Empty', position: [2, 0, -1] as const, size: [2, 1, 1] as const },
        { name: 'South', position: [-2, 1, 3] as const, size: [-3, 2, -2] as const },
      ],
    };
    const blocks = [
      {
        x: 0,
        y: 1,
        z: 3,
        state: 'minecraft:chest[facing=east]',
        entity: chestEntity,
      },
      {
        x: 2,
        y: 2,
        z: 4,
        state: 'minecraft:oak_stairs[facing=north,half=top,shape=straight,waterlogged=true]',
      },
    ];

    const encoded = await encodeExtra('litematic', doc, blocks);
    const decoded = await decodeExtra('litematic', encoded.bytes);
    expect(decoded.title).toBe('MultiSigned');
    expect(decoded.offset).toEqual([-4, 0, -1]);
    expect(decoded.size).toEqual({ width: 8, height: 3, length: 5 });
    expect(decoded.regions).toEqual(doc.regions);
    expect(decoded.blocks).toEqual(blocks);
    const { data } = await read(decoded.blocks[0]!.entity!, { endian: 'big', rootName: true });
    const ent = data as CompoundTag;
    expect([...(ent.Pos as Int32Array)]).toEqual([0, 1, 3]);
    expect(((ent.Data as CompoundTag).Note as Int16).valueOf()).toBe(42);
    expect((ent.Data as CompoundTag).LongId).toBe(9007199254740993n);
    expect([...((ent.Data as CompoundTag).Raw as Int8Array)]).toEqual([1, -128]);
  });

  it('warns and merges overlapping regions, rejects duplicate names and invalid versions', async () => {
    const overlapping = {
      ...createSchematic({ width: 4, height: 1, length: 1 }),
      regions: [
        { name: 'A', position: [0, 0, 0] as const, size: [3, 1, 1] as const },
        { name: 'B', position: [2, 0, 0] as const, size: [2, 1, 1] as const },
      ],
    };
    const merged = await encodeExtra('litematic', overlapping, [
      { x: 2, y: 0, z: 0, state: 'minecraft:stone' },
    ]);
    expect(merged.warnings.some((w) => w.includes('合并区域'))).toBe(true);
    const decodedMerged = await decodeExtra('litematic', merged.bytes);
    expect(decodedMerged.regions).toHaveLength(1);
    expect(decodedMerged.blocks.map((b) => [b.x, b.state])).toEqual([[2, 'minecraft:stone']]);

    // Duplicate region names rejected.
    const dupNames = {
      ...createSchematic({ width: 2, height: 1, length: 1 }),
      regions: [
        { name: 'Same', position: [0, 0, 0] as const, size: [1, 1, 1] as const },
        { name: 'Same', position: [1, 0, 0] as const, size: [1, 1, 1] as const },
      ],
    };
    await expect(encodeExtra('litematic', dupNames, [])).rejects.toThrow(/区域名称重复/);

    // Unknown dataVersion warns and exports verbatim.
    const unknownDv = { ...createSchematic({ width: 1, height: 1, length: 1 }, -1) };
    const unk = await encodeExtra('litematic', unknownDv, [
      { x: 0, y: 0, z: 0, state: 'minecraft:pale_oak_planks' },
    ]);
    expect(unk.warnings.some((w) => w.includes('未做原版方块表校验'))).toBe(true);
    expect((await decodeExtra('litematic', unk.bytes)).dataVersion).toBe(3465);

    // Newer dataVersion rejected without explicit litematicaVersion, accepted with explicit v7.
    const newerDv = createSchematic({ width: 1, height: 1, length: 1 }, 4189);
    await expect(
      encodeExtra('litematic', newerDv, [{ x: 0, y: 0, z: 0, state: 'minecraft:stone' }]),
    ).rejects.toThrow(/Sponge v3/);
    const explicitV7 = await encodeExtra(
      'litematic',
      newerDv,
      [{ x: 0, y: 0, z: 0, state: 'minecraft:stone' }],
      { litematicaVersion: 7 },
    );
    expect((await decodeExtra('litematic', explicitV7.bytes)).dataVersion).toBe(4189);

    // Invalid litematicaVersion rejected.
    await expect(
      encodeExtra('litematic', createSchematic({ width: 1, height: 1, length: 1 }), [], {
        litematicaVersion: 8,
      }),
    ).rejects.toThrow(/v4–v7/);

    // Air block entity rejected.
    await expect(
      encodeExtra('litematic', createSchematic({ width: 1, height: 1, length: 1 }), [
        { x: 0, y: 0, z: 0, state: 'minecraft:air', entity: new Uint8Array([1, 2, 3]) },
      ]),
    ).rejects.toThrow(/空气方块不能包含方块实体/);
  });
});
