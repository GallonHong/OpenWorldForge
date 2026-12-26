// Archivox 2.0.2 (d3df54cf), Copyright 2026 ariamather. Apache-2.0.
// Adapted from apps/studio/src/materialCounts.ts and editor/MaterialLedger.tsx.
// OWF uses weighted palette entries, bounded state values and explicit unknown quantities.
import type { VoxelPreview } from '../voxels';

const pairedPlants = new Set([
  'minecraft:sunflower',
  'minecraft:lilac',
  'minecraft:rose_bush',
  'minecraft:peony',
  'minecraft:tall_grass',
  'minecraft:large_fern',
  'minecraft:pitcher_plant',
  'minecraft:tall_seagrass',
  'minecraft:tall_dry_grass',
]);
const ignored = new Set([
  'minecraft:air',
  'minecraft:cave_air',
  'minecraft:void_air',
  'minecraft:structure_void',
]);
const noEstimate = new Set([
  'minecraft:water',
  'minecraft:lava',
  'minecraft:fire',
  'minecraft:soul_fire',
  'minecraft:bubble_column',
  'minecraft:nether_portal',
  'minecraft:end_portal',
  'minecraft:moving_piston',
  'minecraft:piston_head',
]);

type Material = { id: string; index: number; cells: number; items: number | null };
function multiple(value: unknown, max: number) {
  if (value === undefined) return 1;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= max ? n : null;
}

function itemCount({ id, properties }: VoxelPreview['palette'][number]) {
  if (!id.startsWith('minecraft:') || noEstimate.has(id)) return null;
  if (id.endsWith('_slab') && properties.type === 'double') return 2;
  if ((id.endsWith('_door') || pairedPlants.has(id)) && properties.half === 'upper') return 0;
  if (id.endsWith('_bed') && properties.part === 'head') return 0;
  if (id === 'minecraft:snow') return multiple(properties.layers, 8);
  if (id === 'minecraft:sea_pickle') return multiple(properties.pickles, 4);
  if (id === 'minecraft:candle' || id.endsWith('_candle')) return multiple(properties.candles, 4);
  return 1;
}

export function countMaterials({ palette, source }: Pick<VoxelPreview, 'palette' | 'source'>) {
  const rows = new Map<string, Material>();
  palette.forEach((entry, index) => {
    const { id, count } = entry;
    if (!count || ignored.has(id)) return;
    const items = source === 'bedrock' || source === 'project_bedrock' ? null : itemCount(entry);
    const row = rows.get(id) ?? { id, index, cells: 0, items: 0 };
    row.cells += count;
    row.items = row.items === null || items === null ? null : row.items + items * count;
    rows.set(id, row);
  });
  return [...rows.values()].sort((a, b) => b.cells - a.cells || a.id.localeCompare(b.id));
}

function csvCell(value: string | number) {
  const cell = String(value);
  const safe = /^\s*[=+@\-]|^[\t\r\n]/.test(cell) ? "'" + cell : cell;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export function materialsCsv(rows: readonly Material[]) {
  return [
    ['方块 ID', '格数', '预估用量'],
    ...rows.map(({ id, cells, items }) => [id, cells, items ?? '']),
  ]
    .map((row) => row.map(csvCell).join(','))
    .join('\r\n');
}
