import { describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020';
import schema from '../../../contracts/world-plan.schema.json';
import materialPlan from '../../../contracts/world-plan.material.json';
import invalid from '../../../contracts/world-plan.invalid.json';
import {
  isWorldPlan,
  parseWorldPlanPreview,
  riverValleyExample,
  unpackWorldPlan,
} from './world-plan';

describe('river valley planning', () => {
  it('checks successful and rejected documents with the shared v1 schema', () => {
    const validate = new Ajv2020().compile(schema);
    expect(validate(riverValleyExample())).toBe(true);
    expect(validate(materialPlan)).toBe(true);
    expect(isWorldPlan(materialPlan)).toBe(true);
    const broken = structuredClone(materialPlan);
    broken.regions[0]!.graph!.minSlope = 91;
    expect(validate(broken)).toBe(false);
    expect(isWorldPlan(broken)).toBe(false);
    expect(validate(invalid)).toBe(false);
    expect(validate({ ...riverValleyExample(), write: true })).toBe(false);
  });
  it('shares the Rust draft fixture and keeps saved drafts separate', () => {
    const doc = riverValleyExample();
    expect(isWorldPlan(doc)).toBe(true);
    expect(isWorldPlan(invalid)).toBe(false);
    expect(isWorldPlan({ ...doc, write: true })).toBe(false);
    expect(isWorldPlan({ ...doc, regions: [...doc.regions, doc.regions[0]] })).toBe(false);
    const r = doc.regions[0]!;
    r.name = '测试';
    expect(riverValleyExample().regions[0]!.name).not.toBe(r.name);
    r.holes = Array.from({ length: 17 }, () => [
      [0, 0],
      [0, 1],
      [1, 0],
    ]);
    expect(isWorldPlan(doc)).toBe(false);
    expect(
      isWorldPlan({ ...doc, regions: [{ ...riverValleyExample().regions[0], enabled: 'yes' }] }),
    ).toBe(false);
  });
  it('accepts only the complete surface, rejects submerged trees, bad water and reserved trunks', () => {
    const grid = Array.from({ length: 128 * 128 }, () => [64, null, false, false, false]);
    expect(parseWorldPlanPreview({ columns: grid }).columns).toBe(grid);
    for (const bad of [
      [64, 62, false, false, false],
      [64, 65, true, false, false],
      [64, null, true, true, false],
      [NaN, null, false, false, false],
    ]) {
      grid[0] = bad;
      expect(() => parseWorldPlanPreview({ columns: grid })).toThrow();
    }
    expect(() => parseWorldPlanPreview({ columns: [] })).toThrow();
  });
  it('expands only non-overlapping runs within the checked Sponge bounds', () => {
    const shape: Parameters<typeof unpackWorldPlan>[0] = {
      height: 4,
      offset: [-64, 40, -64],
      palette: ['minecraft:air', 'minecraft:stone', 'minecraft:grass_block'],
      runs: [
        [0, 0, 0, 2, 1],
        [0, 0, 2, 1, 2],
        [127, 127, 3, 1, 1],
      ],
    };
    const list = unpackWorldPlan(shape);
    expect(list).toHaveLength(4);
    expect(list[2]).toEqual({ x: 0, y: 2, z: 0, state: 'minecraft:grass_block' });
    expect(list[3]).toEqual({ x: 127, y: 3, z: 127, state: 'minecraft:stone' });
    expect(() => unpackWorldPlan({ ...shape, height: 62 })).toThrow();
    expect(() =>
      unpackWorldPlan({
        ...shape,
        runs: [
          [0, 0, 1, 2, 1],
          [0, 0, 2, 1, 2],
        ],
      }),
    ).toThrow();
    expect(() => unpackWorldPlan({ ...shape, runs: [[0, 0, 3, 2, 1]] })).toThrow();
    expect(() => unpackWorldPlan({ ...shape, runs: [[0, 0, 0, 1, 7]] })).toThrow();
  });
});
