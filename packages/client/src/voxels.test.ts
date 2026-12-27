import { it, expect } from 'vitest';
import Ajv2020 from 'ajv/dist/2020';
import { parsePreview, fileInput, chunkCoords } from './voxels';
import schema from '../../../contracts/voxel.schema.json';
import demo from '../../../contracts/voxel.example.json';

it('shares the v1 mesh contract and checks palette references and bounds', () => {
  const validate = new Ajv2020().compile(schema);
  expect(validate(demo)).toBe(true);
  expect(parsePreview(demo).pages.length).toBeGreaterThan(1);
  for (const q of [
    [1, 2, 3, 7, 1, 1, 1],
    [1, 2, 3, 1, 1, 1, 9000],
    [0, 0, 0, 1, 20, 1, 1],
  ]) {
    const bad = structuredClone(demo);
    bad.pages[0]!.quads[0] = q;
    expect(() => parsePreview(bad)).toThrow();
  }
});
it('reads an Anvil window without wrapping around the region boundary', async () => {
  const data = new Uint8Array(16384);
  const header = new DataView(data.buffer);
  header.setUint32(31 * 4, 0x201);
  header.setUint32(32 * 4, 0x301);
  header.setUint32(8192, 2);
  header.setUint32(12288, 2);
  data[8196] = data[12292] = 3;
  const input = await fileInput(new File([data], 'r.-1.2.mca'));
  expect(input.bytes.byteLength).toBe(6);
  expect(chunkCoords(input.region!, 31)).toBe('-1, 64');
  // Damage the selected sector. A corrupt distant chunk must not affect this window.
  header.setUint32(input.slot! * 4, 0x901);
  await expect(fileInput(new File([data], 'r.-1.2.mca'))).rejects.toThrow();
});
it('rejects truncated or empty files', async () => {
  await expect(fileInput(new File([], 'empty.mcstructure'))).rejects.toThrow();
  await expect(fileInput(new File([new Uint8Array(8192)], 'empty.mca'))).rejects.toThrow();
});
it('checks editable empty views and partial cell responses', () => {
  const validate = new Ajv2020().compile(schema);
  const edit = {
    token: 42,
    revision: 0,
    dirty: false,
    undo: false,
    redo: false,
    pending: 1,
    protected: null,
  };
  const state = { ...demo, edit, pages: [{ at: [0, 4, 0], quads: [], parts: [[0, 7, 0, 1]] }] };
  expect(validate(state)).toBe(true);
  expect(parsePreview(state).edit?.token).toBe(42);
  expect(validate({ ...state, pages: [] })).toBe(true);
  expect(validate({ ...demo, pages: [] })).toBe(false);
  for (const bad of [
    { ...state, edit: { ...edit, token: 0 } },
    { ...state, pages: [{ at: [0, 4, 0], quads: [], parts: [[16, 0, 0, 1]] }] },
    { ...state, edit: { ...edit, protected: [[1, 2, 3]] } },
  ]) {
    expect(validate(bad)).toBe(false);
    expect(() => parsePreview(bad)).toThrow();
  }
});
it('only admits a tagged terrain refusal without a candidate, even on an empty terrain document', () => {
  const validate = new Ajv2020().compile(schema);
  const edit = {
    token: 2,
    revision: 0,
    pending: 0,
    dirty: false,
    undo: false,
    redo: false,
    protected: null,
    terrainConflict: true,
    warning: 'X 32 Z 5 缺少地表，请补读',
  };
  expect(validate({ ...demo, edit })).toBe(true);
  expect(parsePreview({ ...demo, edit }).edit?.warning).toBe(edit.warning);
  for (const change of [
    { pending: 1 },
    { terrainConflict: false },
    { terrainConflict: undefined },
    { warning: undefined },
    { warning: 1 },
    { warning: '   ' },
    { warning: 'x'.repeat(4097) },
    {
      destination: [
        [0, 3, 0],
        [0, 3, 0],
      ],
    },
    { placement: {} },
    { built: 1 },
    { instance_preview: {} },
  ]) {
    const invalid = { ...demo, edit: { ...edit, ...change } };
    expect(validate(invalid)).toBe(false);
    expect(() => parsePreview(invalid)).toThrow();
  }
});
it('validates clipboard dimensions and pending tool destinations', () => {
  const validate = new Ajv2020().compile(schema);
  const edit = {
    token: 18,
    revision: 1,
    dirty: true,
    undo: true,
    redo: false,
    pending: 4,
    protected: null,
    clipboard: [2, 1, 2],
    destination: [
      [-1, 70, 0],
      [0, 70, 1],
    ],
    warning: '方向属性保留原值',
  };
  const view = { ...demo, edit };
  expect(validate(view)).toBe(true);
  expect(parsePreview(view).edit?.clipboard).toEqual([2, 1, 2]);
  for (const change of [
    { clipboard: [2, 0, 2] },
    { clipboard: [256, 256, 2] },
    {
      destination: [
        [5, 1, 1],
        [2, 1, 1],
      ],
    },
    { pending: 0 },
    { warning: 1 },
  ]) {
    expect(() => parsePreview({ ...demo, edit: { ...edit, ...change } })).toThrow();
  }
});
