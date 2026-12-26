import { renderToStaticMarkup } from 'react-dom/server';
import { it, expect, vi } from 'vitest';
import type { CityPreview } from '@owf/client';
import { TownGrade } from './TownLabels';

it('高差来自当前路线的原生统计，旧地图和没有短程高差的路线不补零', () => {
  const map = { focus: { road: 's1' }, select: vi.fn() };
  const road: CityPreview['streets'][number] = {
    id: 's1',
    tier: 'main',
    width: 5,
    manual: false,
    points: [],
  };
  expect(renderToStaticMarkup(<TownGrade streets={[road]} map={map} />)).toBe('');
  const grade = {
    relief: 6,
    ascent: 9,
    descent: 3,
    maxCut: 2,
    maxFill: 4,
    maxStep: 1,
    switchbacks: 1,
  };
  const show = (extra: object) =>
    renderToStaticMarkup(
      <TownGrade
        streets={[
          { ...road, id: 's2', tier: 'path', grade: { ...grade, ascent: 26 } },
          { ...road, grade: { ...grade, ...extra } },
        ]}
        map={map}
      />,
    );
  const partial = show({});
  expect(partial).toContain('主街 2 · 高差 6 格');
  expect(partial).toContain('累计上升 <b>9</b>');
  expect(partial).not.toContain('26');
  expect(partial).not.toContain('连续 8 格内高差');
  expect(partial).toContain('最大挖深 2 格 · 填高 4 格');
  expect(show({ maxRunRise: 0 })).toContain('连续 8 格内高差最大 0 格');
  expect(show({ maxRunRise: 3 })).toContain('连续 8 格内高差最大 3 格');
  expect(map.select).not.toHaveBeenCalled();
});
