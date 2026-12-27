import { it, expect } from 'vitest';
import { ridgeIntent, nearest } from './terrain-handles';
import type { TerrainObjectState } from './terrain';
const ridge: TerrainObjectState = {
  id: 7,
  start: [-12, 3],
  end: [5, 3],
  blend: { mode: 'raiseTo', target: 70 },
  name: '山口',
  radius: 4,
  falloff: 'linear',
  strength: 1,
  enabled: true,
  hidden: false,
  locked: false,
};
const drag = {
  start: [4, 3] as [number, number],
  end: [5, -6] as [number, number],
  hitY: 68,
  dragY: 24,
};
it('chooses the nearest ridge endpoint and measures a perpendicular foot from the entire axis', () => {
  expect(nearest([ridge.start, ridge.end], drag.start)).toBe(1);
  expect(ridgeIntent('endpoint', drag, ridge, ridge)).toEqual({
    op: 'updateObject',
    id: 7,
    end: [5, -6],
  });
  expect(ridgeIntent('foot', { ...drag, end: [0, -6] }, ridge, ridge)).toMatchObject({ radius: 9 });
  expect(ridgeIntent('shift', drag, ridge, ridge)).toMatchObject({ delta: [1, -9] });
  expect(ridgeIntent('summit', drag, ridge, ridge)).toMatchObject({
    blend: { mode: 'raiseTo', target: 73 },
  });
  expect(ridge.blend).toEqual({ mode: 'raiseTo', target: 70 });
});
it('keeps new offset ridges relative to actual terrain and refuses locked objects', () => {
  expect(ridgeIntent('draw', drag, undefined, ridge)).toMatchObject({
    op: 'addObject',
    blend: { mode: 'offset', amount: 4 },
  });
  expect(() => ridgeIntent('summit', drag, { ...ridge, locked: true }, ridge)).toThrow('未锁定');
});
