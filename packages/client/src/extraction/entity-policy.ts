import type { EntityNotes, WorldExtraction } from '../world-browser/extraction';

// Pair discovery belongs to the native Java reader. Retain both halves or neither.
export function splitChestSlots(src: WorldExtraction, members: { has: (slot: number) => boolean }) {
  const missing: EntityNotes = [];
  for (const [a, b] of src.entityPairs ?? []) {
    if (members.has(a) !== members.has(b))
      missing.push([members.has(a) ? a : b, '双箱缺少另一半，请同时保留或排除两格']);
  }
  return missing;
}

// Restrictions follow the final set of source slots. An unrelated chest inside
// the same bounding box, including a hole, must never disqualify its neighbour.
export function entityReport(src: WorldExtraction, cells?: readonly number[]) {
  const members = cells && src.mode ? new Set(cells) : undefined;
  const selected = (rows?: EntityNotes) =>
    members ? (rows?.filter(([i]) => members.has(i)) ?? []) : (rows ?? []);
  return {
    restricted:
      src.entityPairs?.length && members
        ? [...selected(src.restricted), ...splitChestSlots(src, members)]
        : selected(src.restricted),
    stripped: selected(src.stripped),
    retained: src.mode ? selected(src.entities).length : 0,
    types: selected(src.entityTypes),
  };
}
export type EntityReport = ReturnType<typeof entityReport>;
export const trainingWarning = '训练模式仅供几何识别与手动导出，不能加入素材库';
export function saveRestriction(src: WorldExtraction, cells: readonly number[], store: boolean) {
  if (store && src.mode === 'training') return trainingWarning;
  const [blocked] = entityReport(src, cells).restricted;
  return blocked ? '含受阻方块，无法保存 · ' + blocked[1] : undefined;
}
