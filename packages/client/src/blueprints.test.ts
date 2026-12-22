import { decodeExtra, encodeExtra } from './archivox/extra';
import sample from '../../../contracts/schematic-delta.example.json';
import { expect, it } from 'vitest';
import { createSchematic, decodeSchematic, encodeSchematic } from './archivox';
import { writeJavaNbt } from './archivox/exchange-common';
import { applySchematicDelta, schematicInput, sourceBytes, type Delta } from './blueprints';

async function fixture() {
  const doc = {
    ...createSchematic({ width: 4, height: 2, length: 3 }, 3700),
    offset: [-17, 5, 9] as const,
  };
  const entity = await writeJavaNbt(
    { Id: 'minecraft:chest', Pos: new Int32Array([3, 1, 2]), Data: { CustomName: '小屋' } },
    true,
  );
  return encodeSchematic(doc, [
    { x: 0, y: 0, z: 0, state: 'minecraft:stone' },
    { x: 1, y: 0, z: 0, state: 'minecraft:structure_void' },
    { x: 3, y: 1, z: 2, state: 'minecraft:chest[facing=north]', entity },
  ]);
}
const delta = sample as Delta;
it('normalizes the grid once and keeps the original member of an OWF project', async () => {
  const raw = await fixture();
  const project = new Uint8Array(raw.length + 10);
  project.set(new TextEncoder().encode('OWE1'));
  new DataView(project.buffer).setUint32(4, raw.length, true);
  project.set(raw, 8);
  project.set([123, 125], 8 + raw.length);
  const input = await schematicInput('world.owfedit', project);
  expect(input.blueprint?.original).toEqual(raw);
  const view = new DataView(input.bytes.buffer);
  const end = 8 + view.getUint32(4, true);
  const meta = JSON.parse(new TextDecoder().decode(input.bytes.subarray(8, end)));
  expect(meta.entities).toEqual([23]);
  expect(meta.offset).toEqual([-17, 5, 9]);
  expect(view.getUint16(end + 46, true)).toBe(3);
  expect(input.bytes.subarray(end + 48)).toEqual(project);
  expect(() => sourceBytes(project.slice(0, 12))).toThrow();
});
it('preserves the entity and compares non-block metadata when inserting and removing cells', async () => {
  const original = await fixture();
  const enriched = await decodeSchematic(original);
  const root = enriched.original!;
  const before = await writeJavaNbt({
    ...root,
    Schematic: {
      ...(root.Schematic as object),
      Metadata: { Name: '南门', Test: new Int8Array([-1, 2, 3]) },
    },
  });
  const out = await applySchematicDelta(before, delta);
  const result = await decodeSchematic(out);
  expect(result.blocks.map((b) => b.state)).toEqual([
    'minecraft:structure_void',
    'minecraft:glass',
    'minecraft:chest[facing=north]',
  ]);
  expect(result.blocks[1]).toMatchObject({ x: 2, y: 1, z: 1 });
  expect(result.blocks[2]!.entity).toEqual(enriched.blocks[2]!.entity);
  expect(await applySchematicDelta(before, { palette: [], writes: [] })).toBe(before);
});
it('rejects void, entity, out-of-bounds and duplicate destinations', async () => {
  const raw = await fixture();
  for (const writes of [
    [[-16, 5, 9, 0]],
    [[-14, 6, 11, 0]],
    [[0, 5, 9, 0]],
    [
      [-17, 5, 9, 0],
      [-17, 5, 9, 1],
    ],
  ] as Delta['writes'][]) {
    await expect(applySchematicDelta(raw, { ...delta, writes })).rejects.toThrow();
  }
});
it('preserves the difference between sparse Java template gaps and explicit air', async () => {
  const doc = createSchematic({ width: 3, height: 1, length: 1 });
  const raw = await encodeExtra('nbt', doc, [
    { x: 0, y: 0, z: 0, state: 'minecraft:stone' },
    { x: 2, y: 0, z: 0, state: 'minecraft:glass' },
  ]);
  const edit: Delta = { palette: [{ id: 'minecraft:air' }], writes: [[0, 0, 0, 0]] };
  const result = await decodeExtra('nbt', await applySchematicDelta(raw.bytes, edit, 'nbt'));
  expect(result.coverage).toEqual(new Uint8Array([1, 0, 1]));
  expect(result.blocks).toEqual([{ x: 2, y: 0, z: 0, state: 'minecraft:glass' }]);
  await expect(
    applySchematicDelta(raw.bytes, { ...edit, writes: [[1, 0, 0, 0]] }, 'nbt'),
  ).rejects.toThrow(/缺省/);
});
it('keeps signed Litematica regions and rejects writes between them', async () => {
  const doc = {
    ...createSchematic({ width: 5, height: 1, length: 1 }),
    offset: [-4, 2, 0] as const,
    regions: [
      { name: 'west', position: [-3, 2, 0] as const, size: [-2, 1, 1] as const },
      { name: 'east', position: [0, 2, 0] as const, size: [1, 1, 1] as const },
    ],
  };
  const raw = await encodeExtra('litematic', doc, [{ x: 0, y: 0, z: 0, state: 'minecraft:stone' }]);
  const edit: Delta = { palette: [{ id: 'minecraft:glass' }], writes: [[-3, 2, 0, 0]] };
  const out = await decodeExtra(
    'litematic',
    await applySchematicDelta(raw.bytes, edit, 'litematic'),
  );
  expect(out.regions).toEqual((await decodeExtra('litematic', raw.bytes)).regions);
  expect(out.coverage).toEqual(new Uint8Array([1, 1, 0, 0, 1]));
  expect(out.blocks.map((b) => b.state)).toEqual(['minecraft:stone', 'minecraft:glass']);
  await expect(
    applySchematicDelta(raw.bytes, { ...edit, writes: [[-2, 2, 0, 0]] }, 'litematic'),
  ).rejects.toThrow(/间隙/);
});
