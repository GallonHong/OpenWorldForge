import { expect, it } from 'vitest';
import { frameSamples, surveyArea, visibleSurface } from './area-survey';
import type { Block } from '../../../../packages/client/src/extraction';

function cell(x: number, y: number, z: number, state: string): Block {
  return { x, y, z, at: [x, y, z], state, index: 0, palette: 1 };
}

it('surveys the actual upper bound per column without turning holes or barriers into land', () => {
  const sample = [
    cell(-2, 60, -4, 'minecraft:stone'),
    cell(-2, 62, -4, 'minecraft:water[level=0]'),
    cell(-1, 62, -4, 'minecraft:water[level=0]'),
    cell(-2, 65, -4, 'minecraft:barrier'),
    cell(0, 63, -4, 'minecraft:gray_concrete'),
    cell(1, 65, -4, 'minecraft:light[level=4]'),
    cell(0, 65, -3, 'example:light'),
  ];
  const s = surveyArea(sample, [-2, 60, -4], [4, 6, 2], 0, -4);
  expect(s).toMatchObject({
    visibleColumns: 4,
    waterColumns: 2,
    emptyOrUnknown: 4,
    topY: [62, 65],
    touchesCeiling: 1,
  });
  expect(s.sections[0]?.runs).toEqual([
    [-2, -1, 62, 'minecraft:water'],
    [0, 0, 63, 'minecraft:gray_concrete'],
    [1, 1, null, null],
  ]);
  expect(s.sections[1]?.runs).toEqual([
    [-4, -4, 63, 'minecraft:gray_concrete'],
    [-3, -3, 65, 'example:light'],
  ]);
  expect(visibleSurface({ state: 'minecraft:light_gray_concrete' })).toBe(true);
  expect(() => surveyArea(sample, [-2, 60, -4], [4, 6, 2], -3, -4)).toThrow('超出授权');
  expect(sample).toHaveLength(7);
});

it('all suggested pixel probes hit actual geometry even on a narrow frame', () => {
  const ids = new Uint32Array(320 * 320);
  ids.fill(7, 159 * 320 + 10, 159 * 320 + 310);
  const probes = frameSamples(ids, 320);
  expect(probes).toHaveLength(3);
  for (const p of probes) expect(ids[p.x + p.y * 320]).toBe(7);
  expect(frameSamples(new Uint32Array(64), 8)).toEqual([]);
});
