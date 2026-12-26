import type { CityPreview, StreetGrade, StreetTier } from '@owf/client';

type Route = CityPreview['streets'][number];
export interface RouteQuery {
  routeId?: string;
  tier?: string;
  order?: string;
  offset?: number;
  limit?: number;
}

const labels: Record<StreetTier, string> = {
  main: '主路',
  lane: '支巷',
  path: '步道',
  pier: '码头',
};
const orders = {
  plan: '原生规划顺序',
  gentle: '最大相邻步差、连续 8 格最大高差、全线高差依次从低到高',
  steep: '最大相邻步差、连续 8 格最大高差、全线高差依次从高到低',
  earthwork: '全路宽最大单处挖填值从小到大，不估计总土方',
};

export function routeSummary(s: Route) {
  const g = s.grade;
  const grade = g && {
    relief: g.relief,
    ascent: g.ascent,
    descent: g.descent,
    maxStep: g.maxStep,
    maxCut: g.maxCut,
    maxFill: g.maxFill,
    switchbacks: g.switchbacks,
    maxRunRise: g.maxRunRise,
  };
  return {
    id: s.id,
    tier: s.tier,
    width: s.width,
    manual: s.manual,
    start: s.points.at(0),
    end: s.points.at(-1),
    length: s.points.length,
    grade,
  };
}

// Rank measured routes only. Missing optional samples must not look like flat ground.
function compare(a: StreetGrade | undefined, b: StreetGrade | undefined, order: string) {
  if (!a || !b) return Number(!a) - Number(!b);
  if (order === 'earthwork') return Math.max(a.maxCut, a.maxFill) - Math.max(b.maxCut, b.maxFill);
  const sign = order === 'steep' ? -1 : 1;
  if (a.maxStep !== b.maxStep) return sign * (a.maxStep - b.maxStep);
  if (a.maxRunRise === undefined || b.maxRunRise === undefined) {
    if (a.maxRunRise !== b.maxRunRise) return a.maxRunRise === undefined ? 1 : -1;
  } else if (a.maxRunRise !== b.maxRunRise) return sign * (a.maxRunRise - b.maxRunRise);
  return sign * (a.relief - b.relief);
}

function explain(route: Route) {
  const g = route.grade;
  return {
    ...routeSummary(route),
    classification: route.tier ? labels[route.tier] : '未分级',
    evidence: g
      ? [
          `全线高差 ${g.relief} 格，累计上升 ${g.ascent} 格、下降 ${g.descent} 格`,
          `最大相邻步差 ${g.maxStep} 格`,
          g.maxRunRise === undefined
            ? '未提供连续 8 格高差'
            : `连续 8 格最大高差 ${g.maxRunRise} 格`,
          `全路宽最大挖深 ${g.maxCut} 格、填高 ${g.maxFill} 格，回头弯 ${g.switchbacks} 处`,
        ]
      : ['本次预览未提供高差测量，不能据此判定道路平缓'],
  };
}

export function inspectRoutes(city: CityPreview, query: RouteQuery) {
  const { routeId, tier, order = 'plan', offset = 0, limit = 12 } = query;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    return {
      error: { code: 'INVALID_REQUEST', message: 'offset 从 0 开始，limit 取 1 至 100 的整数' },
    };
  if (
    !Object.hasOwn(orders, order) ||
    (tier !== undefined && tier !== 'unspecified' && !Object.hasOwn(labels, tier))
  )
    return {
      error: {
        code: 'INVALID_REQUEST',
        message:
          'tier 仅支持 main、lane、path、pier、unspecified，order 仅支持 plan、gentle、steep、earthwork',
      },
    };
  const matches = city.streets.filter(
    (s) =>
      (routeId === undefined || s.id === routeId) &&
      (tier === undefined || (s.tier ?? 'unspecified') === tier),
  );
  if (routeId !== undefined && !matches.length)
    return {
      error: {
        code: 'NOT_BOUND',
        message: '当前范围或等级中没有这条路线，请重新查询 plan_inspect',
      },
    };
  if (order !== 'plan') matches.sort((a, b) => compare(a.grade, b.grade, order));
  return {
    total: matches.length,
    measured: matches.filter((s) => s.grade).length,
    order,
    rankBy: orders[order as keyof typeof orders],
    note: '起终点为世界 XYZ，length 为中心线采样点数。上升和下降按起点到终点累计。高差不能代替实际通行验证。',
    routes: matches.slice(offset, offset + limit).map(explain),
    nextOffset: offset + limit < matches.length ? offset + limit : undefined,
  };
}
