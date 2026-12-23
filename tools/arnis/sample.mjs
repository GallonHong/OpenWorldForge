// Deterministic original offline OSM XML / Overpass JSON sample generators.
// Contains zero timestamps so repeated invocations yield byte-identical SHA-256 digests.
import { TOWER_BRIDGE_SPEC } from './upstream.mjs';

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function serializeOsmXml(bounds, nodes, ways, relations = []) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<osm version="0.6" generator="OpenWorldForge-P1-14">',
    `  <bounds minlat="${bounds.minLat}" minlon="${bounds.minLng}" maxlat="${bounds.maxLat}" maxlon="${bounds.maxLng}"/>`,
  ];
  for (const n of nodes) {
    const tagEntries = Object.entries(n.tags ?? {});
    if (tagEntries.length === 0) {
      lines.push(`  <node id="${n.id}" lat="${n.lat}" lon="${n.lon}" version="1"/>`);
    } else {
      lines.push(`  <node id="${n.id}" lat="${n.lat}" lon="${n.lon}" version="1">`);
      for (const [k, v] of tagEntries) {
        lines.push(`    <tag k="${escapeXml(k)}" v="${escapeXml(v)}"/>`);
      }
      lines.push('  </node>');
    }
  }
  for (const w of ways) {
    lines.push(`  <way id="${w.id}" version="1">`);
    for (const ref of w.nodes) {
      lines.push(`    <nd ref="${ref}"/>`);
    }
    for (const [k, v] of Object.entries(w.tags ?? {})) {
      lines.push(`    <tag k="${escapeXml(k)}" v="${escapeXml(v)}"/>`);
    }
    lines.push('  </way>');
  }
  for (const r of relations) {
    lines.push(`  <relation id="${r.id}" version="1">`);
    for (const m of r.members) {
      lines.push(`    <member type="${m.type}" ref="${m.ref}" role="${escapeXml(m.role ?? '')}"/>`);
    }
    for (const [k, v] of Object.entries(r.tags ?? {})) {
      lines.push(`    <tag k="${escapeXml(k)}" v="${escapeXml(v)}"/>`);
    }
    lines.push('  </relation>');
  }
  lines.push('</osm>');
  return lines.join('\n') + '\n';
}

function serializeOverpassJson(bounds, nodes, ways, relations = []) {
  const elements = [];
  for (const n of nodes) {
    const el = { type: 'node', id: n.id, lat: n.lat, lon: n.lon };
    if (n.tags && Object.keys(n.tags).length > 0) el.tags = n.tags;
    elements.push(el);
  }
  for (const w of ways) {
    elements.push({ type: 'way', id: w.id, nodes: w.nodes, tags: w.tags ?? {} });
  }
  for (const r of relations) {
    elements.push({ type: 'relation', id: r.id, members: r.members, tags: r.tags ?? {} });
  }
  return (
    JSON.stringify(
      {
        version: 0.6,
        generator: 'OpenWorldForge-P1-14',
        bounds: {
          minlat: bounds.minLat,
          minlon: bounds.minLng,
          maxlat: bounds.maxLat,
          maxlon: bounds.maxLng,
        },
        elements,
      },
      null,
      2,
    ) + '\n'
  );
}

/**
 * Original ~120x120 m synthetic river crossing sample:
 * - River polygon & centerline flowing south->north
 * - East-west road with elevated bridge span across the river
 * - Two riverside buildings (west & east banks)
 */
export function buildSyntheticRiverSample(format = 'osm') {
  const bounds = { minLat: 0.0, minLng: 0.0, maxLat: 0.001, maxLng: 0.0012 };
  const nodes = [
    // River polygon (closed ring, ~24m wide in middle of bbox)
    { id: 1, lat: 0.0, lon: 0.0005 },
    { id: 2, lat: 0.0, lon: 0.0007 },
    { id: 3, lat: 0.001, lon: 0.0007 },
    { id: 4, lat: 0.001, lon: 0.0005 },
    // River centerline
    { id: 5, lat: 0.0, lon: 0.0006 },
    { id: 6, lat: 0.001, lon: 0.0006 },
    // East-west road + bridge nodes
    { id: 10, lat: 0.0005, lon: 0.00005 },
    { id: 11, lat: 0.0005, lon: 0.00048 },
    { id: 12, lat: 0.0005, lon: 0.00072 },
    { id: 13, lat: 0.0005, lon: 0.00115 },
    // West-bank building
    { id: 20, lat: 0.00018, lon: 0.00012 },
    { id: 21, lat: 0.00018, lon: 0.00032 },
    { id: 22, lat: 0.00036, lon: 0.00032 },
    { id: 23, lat: 0.00036, lon: 0.00012 },
    // East-bank building
    { id: 30, lat: 0.00064, lon: 0.00084 },
    { id: 31, lat: 0.00064, lon: 0.00104 },
    { id: 32, lat: 0.00084, lon: 0.00104 },
    { id: 33, lat: 0.00084, lon: 0.00084 },
  ];
  const ways = [
    {
      id: 1001,
      nodes: [1, 2, 3, 4, 1],
      tags: { natural: 'water', water: 'river', name: 'Sample River' },
    },
    {
      id: 1002,
      nodes: [5, 6],
      tags: { waterway: 'river', name: 'Sample River', width: '22' },
    },
    {
      id: 1003,
      nodes: [10, 11],
      tags: { highway: 'residential', name: 'West Bank Road', lanes: '2' },
    },
    {
      id: 1004,
      nodes: [11, 12],
      tags: { highway: 'secondary', bridge: 'yes', layer: '1', name: 'Sample Bridge', lanes: '2' },
    },
    {
      id: 1005,
      nodes: [12, 13],
      tags: { highway: 'residential', name: 'East Bank Road', lanes: '2' },
    },
    {
      id: 1006,
      nodes: [20, 21, 22, 23, 20],
      tags: { building: 'yes', 'building:levels': '2', height: '8', name: 'West Hall' },
    },
    {
      id: 1007,
      nodes: [30, 31, 32, 33, 30],
      tags: { building: 'yes', 'building:levels': '2', height: '8', name: 'East Hall' },
    },
  ];
  const content =
    format === 'json'
      ? serializeOverpassJson(bounds, nodes, ways)
      : serializeOsmXml(bounds, nodes, ways);
  return {
    name: 'synthetic-river-crossing',
    bounds,
    bboxArg: `${bounds.minLat},${bounds.minLng},${bounds.maxLat},${bounds.maxLng}`,
    format: format === 'json' ? 'overpass-json' : 'osm-xml',
    content,
  };
}

/**
 * Minimal offline Tower Bridge fixture referencing real identifiers
 * (way 378541210, Wikidata Q83125, 3DMR 122) for offline plan & gap verification.
 * Does NOT bundle or embed the 3DMR 122 model.
 */
export function buildTowerBridgeOfflineSample(format = 'osm') {
  const b = TOWER_BRIDGE_SPEC.smallBbox;
  const bounds = { minLat: b.minLat, minLng: b.minLng, maxLat: b.maxLat, maxLng: b.maxLng };
  const nodes = [
    // Thames river strip
    { id: 101, lat: 51.5046, lon: -0.07725 },
    { id: 102, lat: 51.5046, lon: -0.07345 },
    { id: 103, lat: 51.5065, lon: -0.07345 },
    { id: 104, lat: 51.5065, lon: -0.07725 },
    // Bridge deck endpoints (approx 22.65 deg axis)
    { id: 201, lat: 51.50435, lon: -0.0761 },
    { id: 202, lat: 51.50475, lon: -0.07585 },
    { id: 203, lat: 51.50635, lon: -0.07485 },
    { id: 204, lat: 51.50675, lon: -0.0746 },
    // South pier outline
    { id: 301, lat: 51.50502, lon: -0.07582 },
    { id: 302, lat: 51.50502, lon: -0.07556 },
    { id: 303, lat: 51.50522, lon: -0.07556 },
    { id: 304, lat: 51.50522, lon: -0.07582 },
    // North pier outline
    { id: 311, lat: 51.50588, lon: -0.07512 },
    { id: 312, lat: 51.50588, lon: -0.07486 },
    { id: 313, lat: 51.50608, lon: -0.07486 },
    { id: 314, lat: 51.50608, lon: -0.07512 },
  ];
  const ways = [
    {
      id: 900001,
      nodes: [101, 102, 103, 104, 101],
      tags: { natural: 'water', water: 'river', name: 'River Thames (offline excerpt)' },
    },
    {
      id: 900002,
      nodes: [201, 202],
      tags: { highway: 'primary', name: 'Tower Bridge Road (South)' },
    },
    {
      id: TOWER_BRIDGE_SPEC.osmWayId,
      nodes: [202, 203],
      tags: {
        highway: 'primary',
        bridge: 'yes',
        'bridge:structure': 'suspension',
        layer: '1',
        name: 'Tower Bridge',
        wikidata: TOWER_BRIDGE_SPEC.wikidata,
        '3dmr': String(TOWER_BRIDGE_SPEC.threeDmrId),
      },
    },
    {
      id: 900003,
      nodes: [203, 204],
      tags: { highway: 'primary', name: 'Tower Bridge Approach (North)' },
    },
    {
      id: TOWER_BRIDGE_SPEC.pierWayIds.south,
      nodes: [301, 302, 303, 304, 301],
      tags: { man_made: 'bridge', building: 'bridge', name: 'Tower Bridge South Pier' },
    },
    {
      id: TOWER_BRIDGE_SPEC.pierWayIds.north,
      nodes: [311, 312, 313, 314, 311],
      tags: { man_made: 'bridge', building: 'bridge', name: 'Tower Bridge North Pier' },
    },
  ];
  const content =
    format === 'json'
      ? serializeOverpassJson(bounds, nodes, ways)
      : serializeOsmXml(bounds, nodes, ways);
  return {
    name: 'tower-bridge-offline-sample',
    bounds,
    bboxArg: `${bounds.minLat},${bounds.minLng},${bounds.maxLat},${bounds.maxLng}`,
    format: format === 'json' ? 'overpass-json' : 'osm-xml',
    content,
  };
}
