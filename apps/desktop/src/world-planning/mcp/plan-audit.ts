import {
  unpackWorldPlan,
  builtInName,
  projectedRegions,
  type PlanDocument,
  type PlanPreview,
  type worldPlanRuns,
} from '@owf/client';

import { placeIndex } from './plan-places';
import { routeSummary } from './plan-routes';

export type Runs = Awaited<ReturnType<typeof worldPlanRuns>>;

export async function fingerprint(value: unknown) {
  const hash = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('');
}

// The generation clock, page reuse statistics and transport IDs are not plan content.
export function mapDigest(preview: PlanPreview) {
  const { stats: _, ...map } = preview;
  return fingerprint(map);
}

// The blueprint shares a fixed X/Z window, but either rebuild can move its base Y
// or reorder the palette. Compare world-space cells using the validated reader.
export function blockDifference(a: Runs, b: Runs) {
  const before = unpackWorldPlan(a);
  if (a === b) return { added: 0, removed: 0, replaced: 0, unchanged: before.length, changed: 0 };
  const old = new Map<number, string>();
  const index = (x: number, y: number, z: number) => (y * 128 + z) * 128 + x;
  for (const block of before) old.set(index(block.x, block.y + a.offset[1], block.z), block.state);
  let added = 0,
    replaced = 0,
    unchanged = 0;
  for (const block of unpackWorldPlan(b)) {
    const key = index(block.x, block.y + b.offset[1], block.z);
    const state = old.get(key);
    if (state === undefined) added++;
    else {
      if (state === block.state) unchanged++;
      else replaced++;
      old.delete(key);
    }
  }
  return { added, removed: old.size, replaced, unchanged, changed: added + old.size + replaced };
}

export function context(doc: PlanDocument) {
  const city = doc.city;
  return {
    seed: doc.seed,
    window: [
      [-64, -64],
      [63, 63],
    ],
    lockedRegions: doc.nature?.locks ?? [],
    keptColumns: doc.nature?.keep.length ?? 0,
    regions: projectedRegions(doc).map((r) => ({
      id: r.id,
      kind: r.kind,
      enabled: r.enabled,
      boundary: r.boundary,
      seed: r.seed,
      holes: r.holes.length,
      graph: !!r.graph,
      ...(r.kind === 'mountain'
        ? { height: r.height }
        : r.kind === 'lake'
          ? { waterLevel: r.level, depth: r.depth }
          : r.kind === 'forest'
            ? { density: r.density }
            : {}),
      bounds: [
        Math.min(...r.outer.map((p) => p[0])),
        Math.min(...r.outer.map((p) => p[1])),
        Math.max(...r.outer.map((p) => p[0])),
        Math.max(...r.outer.map((p) => p[1])),
      ],
    })),
    city: city && {
      mode: city.mode,
      width: city.width,
      zones: city.zones,
      streets: city.streets,
      assets: city.assets.map(({ id, version, size, entrance }) => ({
        id,
        version,
        size,
        entrance,
      })),
      joint: city.joint && {
        program: city.joint.program,
        relations: city.joint.relations,
        protected: city.joint.protected,
      },
      omitted: city.omit ?? [],
      pinned: city.pins?.map((pin) => pin.lotId) ?? [],
    },
    actions: city
      ? [
          'plan_observe',
          'plan_locate',
          ...(city.joint ? ['plan_adjust', 'plan_relation', 'plan_choose'] : []),
          'plan_style',
          'plan_mainline',
          'plan_lot',
          'plan_asset',
          'plan_places',
          'plan_routes',
          'plan_landscape',
        ]
      : ['plan_landscape', 'plan_observe', 'plan_locate'],
  };
}

export function audit(preview: PlanPreview, offset = 0, limit = 12) {
  const { city, columns, diagnostics, stats } = preview;
  const leaks = columns.filter((c) => c[4]).length;
  const page = <T>(items: T[] = []) => items.slice(offset, offset + limit);
  const buildings = new Map(city?.buildings.map((b) => [b.lotId, b]));
  const sites = city && placeIndex(city);
  const total = Math.max(
    city?.places?.length ?? 0,
    city?.lots.length ?? 0,
    city?.issues.length ?? 0,
    city?.streets.length ?? 0,
    diagnostics?.length ?? 0,
    preview.nature?.conflicts.length ?? 0,
  );
  return {
    valid: !leaks && (city?.valid ?? true) && !preview.nature?.conflicts.length,
    nature: preview.nature && {
      conflicts: page(preview.nature.conflicts),
      riskCount: preview.nature.risks.length,
      cut: preview.nature.cut,
      filled: preview.nature.filled,
      pinned: preview.nature.pinned.length,
      reeds: preview.nature.reeds.length,
    },
    leaks,
    waterColumns: columns.filter((c) => c[1] !== null).length,
    reservedColumns: columns.filter((c) => c[3]).length,
    stats,
    diagnostics: page(diagnostics),
    city: city && {
      streets: city.streets.length,
      tiers: sites?.tiers,
      places: city.places?.length ?? 0,
      placeCounts: sites?.counts,
      locations: page(city.places),
      junctions: city.junctions.length,
      roadCells: city.roadCells.length,
      lots: city.lots.length,
      buildings: city.buildings.length,
      issues: city.issues.length,
      routes: page(city.streets).map(routeSummary),
      parcels: page(city.lots).map((l) => {
        const b = buildings.get(l.id);
        return {
          id: l.id,
          regionId: l.regionId,
          places: sites?.byLot.get(l.id) ?? [],
          cells: l.cells.length,
          frontage: l.frontage.length,
          reason: l.reason,
          building: b && {
            assetId: b.assetId,
            version: b.version,
            source: builtInName(b.assetId, b.version) ? 'builtin' : 'bound',
            origin: b.origin,
            rotation: b.rotation,
            entrance: b.entrance,
            pathLength: b.path.length,
          },
        };
      }),
      findings: page(city.issues),
    },
    nextOffset: offset + limit < total ? offset + limit : undefined,
  };
}
