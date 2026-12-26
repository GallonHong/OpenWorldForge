import {
  builtInName,
  type CityPlace,
  type CityPlan,
  type CityPreview,
  type PlanPreview,
  type XYZ,
} from '@owf/client';

export type PlaceQuery = {
  kind?: CityPlace['kind'];
  regionId?: number;
  lotId?: string;
  offset?: number;
  limit?: number;
};

const labels = { pier: '码头', fishMarket: '鱼市', tavern: '酒馆', lookout: '观景台' };
const distance = (a: XYZ, b: XYZ) => Math.abs(a[0] - b[0]) + Math.abs(a[2] - b[2]);
const slot = (x: number, z: number) => (z + 64) * 128 + x + 64;
function tally(keys: string[]) {
  const counts: Record<string, number> = {};
  for (const key of keys) counts[key] = (counts[key] ?? 0) + 1;
  return counts;
}

/** Link only by the native lot ID. Neither coincident positions nor proximity establish ownership. */
export function placeIndex(city: CityPreview) {
  const places = city.places ?? [];
  const owners = new Map(city.lots.map((l) => [l.id, l.regionId]));
  const byLot = new Map<string, CityPlace['kind'][]>();
  for (const p of places) {
    if (!p.lotId || owners.get(p.lotId) !== p.regionId) continue;
    const kinds = byLot.get(p.lotId) ?? [];
    if (!kinds.includes(p.kind)) kinds.push(p.kind);
    byLot.set(p.lotId, kinds);
  }
  return {
    byLot,
    counts: tally(places.map((p) => p.kind)),
    tiers: tally(city.streets.map((s) => s.tier ?? 'unspecified')),
  };
}

// Observations from the final surface only. No synthetic route or inferred membership.
// A page has at most 100 sites; its worst case is 100 scans of the 128² window.
export function inspectPlaces(
  doc: CityPlan,
  map: PlanPreview,
  city: CityPreview,
  query: PlaceQuery,
) {
  const { offset = 0, limit = 12, regionId, kind, lotId } = query;
  const all = city.places ?? [];
  const lots = new Map(city.lots.map((l) => [l.id, l]));
  const buildings = new Map(city.buildings.map((b) => [b.lotId, b]));
  const zones = new Map(doc.zones.map((z) => [z.regionId, z]));
  const roads = new Set(city.roadCells.map(([x, z]) => slot(x, z)));
  const pins = new Set(doc.pins?.map((p) => p.lotId));
  const skipped = new Set(doc.omit);
  const water: XYZ[] = [];
  map.columns.forEach((c, i) => {
    if (c[1] !== null) water.push([(i % 128) - 64, c[1], Math.floor(i / 128) - 64]);
  });
  const piers = all.filter((p) => p.kind === 'pier');
  const matches = all.filter(
    (p) =>
      (!kind || p.kind === kind) &&
      (regionId === undefined || p.regionId === regionId) &&
      (!lotId || p.lotId === lotId),
  );
  const lotInfo = (id: string) => {
    const lot = lots.get(id);
    if (!lot) return;
    const b = buildings.get(id);
    const end = b?.path.at(-1);
    return {
      lotId: id,
      regionId: lot.regionId,
      frontage: lot.frontage.length,
      area: lot.cells.length,
      locked: pins.has(id),
      omitted: skipped.has(id),
      occupancy: b ? 'built' : skipped.has(id) ? 'omitted' : 'unplaced',
      reason: lot.reason,
      building: b && {
        assetId: b.assetId,
        version: b.version,
        source: builtInName(b.assetId, b.version) ? 'builtin' : 'bound',
        origin: b.origin,
        rotation: b.rotation,
        entrance: b.entrance,
        pathLength: b.path.length,
        roadEnd: end,
        endsOnRoad: !!end && roads.has(slot(end[0], end[2])),
      },
    };
  };
  const requested = lotId ? lotInfo(lotId) : undefined;
  const zonesInScope = doc.zones.filter(
    (z) =>
      (regionId === undefined || z.regionId === regionId) &&
      (!requested || requested.regionId === z.regionId),
  );
  const unavailable = requested?.omitted
    ? '该地块被指定留空。'
    : requested?.occupancy === 'unplaced' && requested.reason
      ? '该地块未落位。' + requested.reason
      : !zonesInScope.some((z) => z.landmarks === true)
        ? '查询范围没有启用自动生活设施。'
        : '当前结果中没有匹配的设施，请查看地块原因和全城诊断。';
  return {
    zones: zonesInScope.map((z) => ({
      regionId: z.regionId,
      style: z.style,
      landmarks: z.landmarks === true,
    })),
    emptyReason: matches.length ? undefined : unavailable,
    total: matches.length,
    nextOffset: offset + limit < matches.length ? offset + limit : undefined,
    lot: regionId === undefined || requested?.regionId === regionId ? requested : undefined,
    distanceNote:
      '按规划结果的 X/Z 水平格距测量，沿两轴相加。周围高差取半径 4 格方窗。邻近不代表道路可达、地块归属或生成原因。',
    places: matches.slice(offset, offset + limit).map((p) => {
      let nearestWater = Infinity,
        nearestPier = Infinity,
        low = Infinity,
        high = -Infinity;
      for (const w of water) nearestWater = Math.min(nearestWater, distance(p.at, w));
      for (const pier of piers)
        if (pier.regionId === p.regionId && p.kind !== 'pier')
          nearestPier = Math.min(nearestPier, distance(p.at, pier.at));
      const [x, , z] = p.at;
      for (let v = Math.max(-64, z - 4); v <= Math.min(63, z + 4); v++) {
        for (let u = Math.max(-64, x - 4); u <= Math.min(63, x + 4); u++) {
          const sample = map.columns[slot(u, v)];
          if (!sample) continue;
          low = Math.min(low, sample[0]);
          high = Math.max(high, sample[0]);
        }
      }
      const zone = zones.get(p.regionId);
      const lot =
        p.lotId && lots.get(p.lotId)?.regionId === p.regionId ? lotInfo(p.lotId) : undefined;
      const evidence = [labels[p.kind], `标高 ${p.at[1]}`];
      if (Number.isFinite(nearestWater)) evidence.push(`距可见水面 ${nearestWater} 格`);
      if (Number.isFinite(nearestPier)) evidence.push(`距同区最近码头 ${nearestPier} 格`);
      if (Number.isFinite(low)) evidence.push(`周边高差 ${high - low} 格`);
      if (lot?.building?.endsOnRoad)
        evidence.push(`入口连线 ${lot.building.pathLength} 格，终点在路面`);
      return {
        kind: p.kind,
        at: p.at,
        regionId: p.regionId,
        style: zone?.style,
        lotId: p.lotId,
        lot,
        waterDistance: Number.isFinite(nearestWater) ? nearestWater : null,
        pierDistance: Number.isFinite(nearestPier) ? nearestPier : null,
        relief: Number.isFinite(low) ? high - low : null,
        evidence,
      };
    }),
  };
}
