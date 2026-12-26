import type { CityPlace, CityPreview, StreetTier } from '@owf/client';
export const tierNames: Record<StreetTier, string> = {
  main: '主街',
  lane: '邻里路',
  path: '小径',
  pier: '码头栈道',
};
export const tierColor: Record<StreetTier, string> = {
  main: '#fff4cf',
  lane: '#d5dce6',
  path: '#cab091',
  pier: '#eea764',
};
export const placeInfo = {
  pier: { name: '码头', purpose: '沿木栈道走到水边。标记指向码头起点。', color: '#74d7ff' },
  fishMarket: {
    name: '鱼市',
    purpose: '有顶棚的鱼摊，面向街道，供沿岸集市使用。',
    color: '#ffbc78',
  },
  tavern: { name: '酒馆', purpose: '临街的小酒馆，供行人歇脚。标记指向门槛。', color: '#f09cbd' },
  lookout: { name: '观景台', purpose: '沿步行路线登上山亭，俯看附近的街区。', color: '#b8e98c' },
} as const;
export const placeKey = (p: CityPlace) => [p.regionId, p.kind, p.lotId ?? '', ...p.at].join('|');
export function tiers(preview?: CityPreview) {
  const widths = new Map<StreetTier, Set<number>>();
  for (const s of preview?.streets ?? []) {
    if (!s.tier) continue;
    const sizes = widths.get(s.tier) ?? new Set<number>();
    sizes.add(s.width);
    widths.set(s.tier, sizes);
  }
  return (Object.keys(tierNames) as StreetTier[]).flatMap((tier) => {
    const sizes = widths.get(tier);
    if (!sizes) return [];
    const lo = Math.min(...sizes),
      hi = Math.max(...sizes);
    return [{ tier, name: tierNames[tier], width: lo === hi ? String(lo) : lo + '–' + hi }];
  });
}
// Screen-space callouts sit in the map gutters. Order each side from north to south.
// When the viewport is crowded, keep one of each kind and the current selection first.
export function callouts(places: CityPlace[], size: number, selected?: string) {
  const gap = 27,
    limit = Math.floor(size / gap);
  if (!limit) return [];
  const priorities = new Map<string, number>();
  const seen = new Set<string>();
  for (const p of places) {
    const key = placeKey(p);
    priorities.set(key, key === selected ? 0 : seen.has(p.kind) ? 2 : 1);
    seen.add(p.kind);
  }
  const order = [...places].sort(
    (a, b) => priorities.get(placeKey(a))! - priorities.get(placeKey(b))!,
  );
  const sides: { left: CityPlace[]; right: CityPlace[] } = { left: [], right: [] };
  for (const p of order.slice(0, limit * 2)) {
    const near = p.at[0] < 0 || (p.kind === 'pier' && p.at[0] < 20) ? 'left' : 'right',
      far = near === 'left' ? 'right' : 'left';
    sides[sides[near].length < limit ? near : far].push(p);
  }
  return (['left', 'right'] as const).flatMap((side) => {
    const items = sides[side].sort((a, b) => a.at[2] - b.at[2]);
    let last = -gap;
    return items.map((place, i) => {
      const [x, , z] = place.at.map((n) => ((n + 64.5) * size) / 128);
      const min = last + gap,
        max = size - (items.length - i) * gap;
      let top = Math.min(max, Math.max(min, Math.round(z! - gap / 2)));
      const ticks = side === 'left' ? [0.25, 0.5, 0.75] : [0.5];
      // Keep the leaders clear of the map's coordinate ticks in each gutter.
      for (const t of ticks) {
        const delta = top + gap / 2 - size * t;
        if (Math.abs(delta) < 14) {
          const up = size * t - 14 - gap / 2,
            down = size * t + 14 - gap / 2;
          if (up >= min && (delta <= 0 || down > max)) top = up;
          else if (down <= max) top = down;
        }
      }
      last = top;
      return { place, side, x: x!, y: z!, center: top + gap / 2, key: placeKey(place) };
    });
  });
}
