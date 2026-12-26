import { chunkKey } from './coords';
import type { BrowserView } from './desktop';
import { selectionSize, type ExtractionSelection } from './extraction';
import { AIR } from './surface-atlas';

// An explicit starting range, never a claim of completeness. Use only the
// full foreground height columns. No cached LOD pixel can extend a selection.
export function suggestHeight(view: BrowserView, selection: ExtractionSelection) {
  const [a, b] = selection.bounds;
  const check: ExtractionSelection = {
    bounds: [
      [a[0], 0, a[2]],
      [b[0], 0, b[2]],
    ],
    subtract: [],
  };
  selectionSize(check);
  const cols = new Map(
    view.tiles.filter((t) => t.status === 'loaded').map((t) => [chunkKey(t.chunkX, t.chunkZ), t]),
  );
  const context: number[] = [];
  let roof = -Infinity,
    low = Infinity;
  for (let z = a[2] - 2; z <= b[2] + 2; z++)
    for (let x = a[0] - 2; x <= b[0] + 2; x++) {
      const inside = x >= a[0] && x <= b[0] && z >= a[2] && z <= b[2];
      const t = cols.get(chunkKey(Math.floor(x / 16), Math.floor(z / 16)));
      const h = t?.top[(x & 15) + (z & 15) * 16];
      if (h === undefined || h === AIR) {
        if (inside) throw Error('选区有未读或空白地表，请靠近建筑后重试，或手动填写高度。');
        continue;
      }
      if (inside) {
        roof = Math.max(roof, h);
        low = Math.min(low, h);
      } else if (!/(?:leaves|_log|water|vine)$/.test(t?.blocks[(x & 15) + (z & 15) * 16] ?? ''))
        context.push(h);
    }
  if (context.length < 8) throw Error('缺少周边街面，请手动填写高度。');
  context.sort((a, b) => a - b);
  const ground = Math.min(low, context[Math.floor(context.length * 0.2)]!);
  const next: ExtractionSelection = {
    bounds: [
      [a[0], ground - 8, a[2]],
      [b[0], roof + 1, b[2]],
    ],
    subtract: selection.subtract,
  };
  for (const [c, d] of selection.subtract) {
    next.bounds[0][1] = Math.min(next.bounds[0][1], c[1]);
    next.bounds[1][1] = Math.max(next.bounds[1][1], d[1]);
  }
  selectionSize(next);
  return next;
}
