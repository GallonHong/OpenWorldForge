import { Int16, Int32, read, write, type CompoundTag } from 'nbtify';
import { describe, expect, it } from 'vitest';
import { createSchematic, decodeSchematic, encodeSchematic } from '../index';
import type { SceneBlock } from '../scene';
import { decodeExtra, encodeExtra } from './index';

async function makeOriginalSample() {
  const chestPos = [1, 1, 2] as const;
  const chestEntity = await write(
    {
      Id: 'minecraft:chest',
      Pos: new Int32Array(chestPos),
      Data: {
        SlotCount: new Int16(27),
        Seed: 9007199254740993n,
        Marker: new Int8Array([-128, 7, 127]),
      },
    },
    { endian: 'big', rootName: '' },
  );

  const blocks: SceneBlock[] = [
    { x: 0, y: 0, z: 0, state: 'minecraft:oak_log[axis=z]' },
    { x: 1, y: 1, z: 2, state: 'minecraft:chest[facing=north]', entity: chestEntity },
    { x: 2, y: 0, z: 1, state: 'minecraft:oak_slab[type=top,waterlogged=true]' },
    {
      x: 3,
      y: 2,
      z: 3,
      state: 'minecraft:oak_stairs[facing=west,half=top,shape=inner_left,waterlogged=true]',
    },
    { x: 4, y: 1, z: 0, state: 'create:copycat_panel[facing=east,waterlogged=false]' },
    { x: 4, y: 2, z: 3, state: 'minecraft:structure_void' },
  ];

  const doc = {
    ...createSchematic({ width: 5, height: 3, length: 4 }),
    title: 'InteropSample',
    offset: [-7, -2, 11] as const,
    original: {
      Schematic: {
        Biomes: { Palette: { 'minecraft:plains': new Int32(0) }, Data: new Uint8Array(20) },
        Entities: [{ Id: 'minecraft:armor_stand' }],
      },
    },
  };

  return { doc, blocks, chestPos };
}

function normalizeBlocks(blocks: readonly SceneBlock[]) {
  return blocks
    .map((b) => ({ x: b.x, y: b.y, z: b.z, state: b.state, hasEntity: b.entity !== undefined }))
    .sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
}

describe('Three-format interoperability: .schem <-> .nbt <-> .litematic (M7)', () => {
  it('converts schem -> nbt -> schem and reports expected losses (offset, void, entities, biomes)', async () => {
    const { doc, blocks, chestPos } = await makeOriginalSample();
    const schemDoc = await decodeSchematic(await encodeSchematic(doc, blocks));
    const nbtRes = await encodeExtra('nbt', schemDoc, schemDoc.blocks);
    expect(nbtRes.warnings.some((w) => w.includes('源偏移'))).toBe(true);
    expect(nbtRes.warnings.some((w) => w.includes('1 个结构空位'))).toBe(true);
    expect(nbtRes.warnings.some((w) => w.includes('1 个普通实体'))).toBe(true);
    expect(nbtRes.warnings.some((w) => w.includes('群系'))).toBe(true);
    expect(nbtRes.warnings.some((w) => w.includes('create'))).toBe(true);

    const nbtDoc = await decodeExtra('nbt', nbtRes.bytes);
    expect(nbtDoc.offset).toEqual([0, 0, 0]);
    const roundSchem = await decodeSchematic(await encodeSchematic(nbtDoc, nbtDoc.blocks));
    expect(normalizeBlocks(roundSchem.blocks)).toEqual(
      normalizeBlocks(blocks.filter((b) => b.state !== 'minecraft:structure_void')),
    );

    const chest = roundSchem.blocks.find((b) => b.entity !== undefined)!;
    const { data } = await read(chest.entity!, { endian: 'big', rootName: true });
    const ent = data as CompoundTag;
    expect([...(ent.Pos as Int32Array)]).toEqual([...chestPos]);
    expect(((ent.Data as CompoundTag).SlotCount as Int16).valueOf()).toBe(27);
    expect((ent.Data as CompoundTag).Seed).toBe(9007199254740993n);
    expect([...((ent.Data as CompoundTag).Marker as Int8Array)]).toEqual([-128, 7, 127]);
  });

  it('converts schem -> litematic -> schem preserving offset, void, states, and entities', async () => {
    const { doc, blocks } = await makeOriginalSample();
    const schemDoc = await decodeSchematic(await encodeSchematic(doc, blocks));
    const liteRes = await encodeExtra('litematic', schemDoc, schemDoc.blocks);
    expect(liteRes.warnings.some((w) => w.includes('1 个普通实体'))).toBe(true);
    expect(liteRes.warnings.some((w) => w.includes('群系'))).toBe(true);
    expect(liteRes.warnings.some((w) => w.includes('create'))).toBe(true);

    const liteDoc = await decodeExtra('litematic', liteRes.bytes);
    expect(liteDoc.offset).toEqual([-7, -2, 11]);
    expect(liteDoc.size).toEqual({ width: 5, height: 3, length: 4 });
    const roundSchem = await decodeSchematic(await encodeSchematic(liteDoc, liteDoc.blocks));
    expect(roundSchem.offset).toEqual([-7, -2, 11]);
    expect(normalizeBlocks(roundSchem.blocks)).toEqual(normalizeBlocks(blocks));
  });

  it('converts litematic -> nbt -> litematic and reports region/offset/void losses', async () => {
    const { doc, blocks } = await makeOriginalSample();
    const multiDoc = {
      ...doc,
      regions: [
        { name: 'West', position: [-7, -2, 11] as const, size: [2, 3, 4] as const },
        { name: 'East', position: [-5, -2, 11] as const, size: [3, 3, 4] as const },
      ],
    };
    const liteBytes = (await encodeExtra('litematic', multiDoc, blocks)).bytes;
    const liteDoc = await decodeExtra('litematic', liteBytes);
    expect(liteDoc.regions).toHaveLength(2);

    const nbtRes = await encodeExtra('nbt', liteDoc, liteDoc.blocks);
    expect(nbtRes.warnings.some((w) => w.includes('区域分组'))).toBe(true);
    expect(nbtRes.warnings.some((w) => w.includes('源偏移'))).toBe(true);
    expect(nbtRes.warnings.some((w) => w.includes('1 个结构空位'))).toBe(true);

    const nbtDoc = await decodeExtra('nbt', nbtRes.bytes);
    const backLite = await decodeExtra(
      'litematic',
      (await encodeExtra('litematic', nbtDoc, nbtDoc.blocks)).bytes,
    );
    expect(backLite.regions).toHaveLength(1);
    expect(backLite.offset).toEqual([0, 0, 0]);
    expect(normalizeBlocks(backLite.blocks)).toEqual(
      normalizeBlocks(blocks.filter((b) => b.state !== 'minecraft:structure_void')),
    );
  });
});
