import { afterEach, expect, it, vi } from 'vitest';
import * as sponge from '../archivox';
import { nbtCompound, writeJavaNbt } from '../archivox/exchange-common';
import { schematicInput } from '../blueprints';
import { encodeVerifiedSchematic, type JavaStructurePlan } from './verified-schematic';

const stair = 'minecraft:oak_stairs[facing=west,half=top,shape=straight,waterlogged=false]';
const window =
  'minecraft:glass_pane[east=true,north=false,south=false,waterlogged=false,west=true]';
const plan: JavaStructurePlan = {
  min: [-513, -12, -1],
  size: [3, 2, 4],
  dataVersion: 3465,
  palette: ['minecraft:air', stair, window, 'minecraft:stone'],
  cells: [
    [23, 1],
    [3, 2],
    [0, 3],
    [2, 3],
    [12, 3],
    [14, 3],
  ],
};
afterEach(() => vi.restoreAllMocks());

it('preserves negative offset, Y/Z stride, directional states and both door cells as explicit air', async () => {
  const original = structuredClone(plan);
  const bytes = await encodeVerifiedSchematic(plan);
  expect(plan).toEqual(original);
  const read = await sponge.decodeSchematic(bytes);
  expect(read.offset).toEqual(plan.min);
  expect(read.size).toEqual({ width: 3, height: 2, length: 4 });
  expect(read.blocks).toContainEqual({ x: 2, y: 1, z: 3, state: stair });
  expect(read.blocks).toContainEqual({ x: 0, y: 0, z: 1, state: window });
  const input = await schematicInput('copy.schem', bytes);
  expect(input.blueprint).toMatchObject({ version: 3, dataVersion: 3465, entities: 0 });
  const view = new DataView(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength);
  const start = 8 + view.getUint32(4, true);
  const metadata = JSON.parse(new TextDecoder().decode(input.bytes.subarray(8, start)));
  expect(metadata.offset).toEqual(plan.min);
  expect(metadata.entities).toEqual([]);
  expect(metadata.palette[0].id).toBe('minecraft:air');
  const cell = (index: number) => view.getUint16(start + 2 * index, true);
  expect([cell(1), cell(13)]).toEqual([0, 0]);
  expect(metadata.palette[cell(23)]).toEqual({
    id: 'minecraft:oak_stairs',
    properties: { facing: 'west', half: 'top', shape: 'straight', waterlogged: 'false' },
  });
  for (let i = 0; i < 24; i++) expect(cell(i) === 0).toBe(!plan.cells.some(([pos]) => pos === i));
});
it('retains full declared bounds even for a completely empty region at signed extremes', async () => {
  const empty: JavaStructurePlan = {
    min: [-2147483648, 0, 2147483647],
    size: [512, 1, 1],
    dataVersion: 3465,
    palette: ['minecraft:air'],
    cells: [],
  };
  const result = await sponge.decodeSchematic(await encodeVerifiedSchematic(empty));
  expect(result.blocks).toEqual([]);
  expect(result.offset).toEqual(empty.min);
  expect(result.size.width).toBe(512);
});
it.each<[string, Partial<JavaStructurePlan>]>([
  ['zero axis', { size: [3, 0, 1] }],
  ['oversize axis', { size: [1, 513, 1] }],
  ['volume', { size: [101, 100, 100] }],
  ['fractional offset', { min: [0.5, 0, 1] }],
  ['upper overflow', { min: [2147483647, 0, 0] }],
  ['invalid data version', { dataVersion: -1 }],
  ['no air', { palette: ['minecraft:stone'] }],
  [
    'noncanonical state',
    { palette: ['minecraft:air', 'minecraft:oak_stairs[half=top,facing=west]'], cells: [[0, 1]] },
  ],
  ['duplicate state', { palette: ['minecraft:air', stair, stair], cells: [[0, 1]] }],
  ['unknown coverage', { palette: ['minecraft:air', 'minecraft:structure_void'], cells: [[0, 1]] }],
  [
    'duplicate index',
    {
      cells: [
        [1, 1],
        [1, 2],
      ],
    },
  ],
  ['out of range', { cells: [[24, 1]] }],
  ['bad palette index', { cells: [[0, 4]] }],
  ['air in sparse list', { cells: [[0, 0]] }],
  ['fractional index', { cells: [[0.5, 1]] }],
])('rejects %s before encoding', async (_, bad) => {
  const encode = vi.spyOn(sponge, 'encodeSchematic');
  await expect(encodeVerifiedSchematic({ ...plan, ...bad })).rejects.toThrow();
  expect(encode).not.toHaveBeenCalled();
});
it('refuses extra entity data instead of dropping it', async () => {
  const withEntity = { ...plan, entities: [{ id: 'minecraft:armor_stand' }] };
  await expect(encodeVerifiedSchematic(withEntity)).rejects.toThrow(/实体/);
});

it.each(['offset', 'extent', 'orientation', 'hole', 'missing', 'entity', 'block entity'])(
  'blocks output with a changed %s after a real encode and decode',
  async (change) => {
    const actual = sponge.encodeSchematic;
    vi.spyOn(sponge, 'encodeSchematic').mockImplementationOnce(async (doc, blocks) => {
      if (change === 'offset') return actual({ ...doc, offset: [0, 0, 0] }, blocks);
      if (change === 'extent') return actual({ ...doc, size: { ...doc.size, height: 3 } }, blocks);
      if (change === 'missing') return actual(doc, blocks.slice(1));
      if (change === 'hole')
        return actual(
          doc,
          blocks.map((b) => (b.state === stair ? { ...b, x: 1, y: 0, z: 0 } : b)),
        );
      if (change === 'orientation')
        return actual(
          doc,
          blocks.map((b) => ({ ...b, state: b.state.replace('facing=west', 'facing=east') })),
        );
      const real = await sponge.decodeSchematic(await actual(doc, blocks));
      const schematic = nbtCompound(real.original?.Schematic, 'Schematic');
      if (change === 'block entity') {
        const container = nbtCompound(schematic.Blocks, 'Blocks');
        container.BlockEntities = [{ Id: 'minecraft:chest', Pos: new Int32Array([0, 0, 0]) }];
      } else schematic.Entities = [{ Id: 'minecraft:pig' }];
      return writeJavaNbt({ Schematic: schematic });
    });
    await expect(encodeVerifiedSchematic(plan)).rejects.toThrow(/回读/);
  },
);
