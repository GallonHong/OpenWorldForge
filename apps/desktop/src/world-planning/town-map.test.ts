import { it, expect } from 'vitest';
import type { CityPlace, CityPreview } from '@owf/client';
import { callouts, placeKey, tiers } from './town-map';

it('地图两侧的场所标签避免互相遮挡，窄屏优先保留选中场所和每种设施', () => {
  const places: CityPlace[] = Array.from({ length: 36 }, (_, i) => ({
    kind: (['pier', 'tavern', 'lookout', 'fishMarket'] as const)[i % 4]!,
    regionId: 1,
    at: [i + 5, 65, 0],
  }));
  const selected = placeKey(places.at(-1)!);
  for (const size of [170, 225, 512]) {
    const labels = callouts(places, size, selected);
    expect(labels.some((a) => a.key === selected)).toBe(true);
    expect(new Set(labels.map((a) => a.place.kind)).size).toBe(4);
    for (const side of ['left', 'right']) {
      const column = labels.filter((a) => a.side === side);
      for (const [i, l] of column.entries()) {
        expect(l.center).toBeGreaterThanOrEqual(12);
        expect(l.center).toBeLessThanOrEqual(size - 12);
        if (i) expect(l.center - column[i - 1]!.center).toBeGreaterThanOrEqual(26);
      }
    }
  }
});
it('图例只显示地图返回的道路，宽度同类合并为范围', () => {
  const streets: CityPreview['streets'] = [
    { id: 'a', width: 3, manual: false, tier: 'main', points: [] },
    { id: 'b', width: 5, manual: false, tier: 'main', points: [] },
    { id: 'c', width: 1, manual: false, tier: 'path', points: [] },
    { id: 'd', width: 7, manual: true, points: [] },
  ];
  const base = {
    valid: true,
    streets,
    lots: [],
    roadCells: [],
    buildings: [],
    junctions: [],
    issues: [],
  };
  expect(tiers(base)).toEqual([
    { tier: 'main', name: '主街', width: '3–5' },
    { tier: 'path', name: '小径', width: '1' },
  ]);
});
