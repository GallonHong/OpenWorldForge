import { paintCapture, type CaptureFrame } from '@owf/viewport';
import type { XYZ } from '@owf/client';
import { slot } from '../../../../packages/client/src/extraction';

type Mark = { id: number; role: string };
// Label only frame-visible cells. A projected centroid behind another
// surface must never be treated as the block in front of it.
export function annotate(
  frame: CaptureFrame,
  cells: { at: XYZ }[],
  min: XYZ,
  size: XYZ,
  marks: Mark[],
  delta?: { mask: Set<number>; source: Set<number> },
) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const width = frame.camera.size;
  const desired = new Map(marks.map((a) => [a.id, a]));
  const mapping = cells.map((c) => slot(c.at, size, min) + 1);
  const hits = new Map<number, number[]>();
  const rgba = delta ? frame.rgba.slice() : frame.rgba;
  frame.ids.forEach((key, pixel) => {
    if (!key) return;
    const id = mapping[key - 1]!;
    if (delta) {
      const included = delta.mask.has(id - 1);
      if (included !== delta.source.has(id - 1)) {
        const tint = included ? [255, 99, 76] : [34, 246, 180];
        for (let k = 0; k < 3; k++)
          rgba[4 * pixel + k] = 0.32 * rgba[4 * pixel + k]! + 0.68 * tint[k]!;
      }
    }
    if (!desired.has(id)) return;
    const points = hits.get(id) ?? [];
    points.push(pixel);
    hits.set(id, points);
  });
  paintCapture(canvas, { ...frame, rgba });
  const labels: { id: number; x: number; y: number }[] = [];
  const used: { x: number; y: number }[] = [];
  ctx.font = 'bold 12px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const [id, pixels] of hits) {
    const p = pixels[Math.floor(pixels.length / 2)]!;
    const x = p % width,
      y = Math.floor(p / width);
    const role = desired.get(id)!.role;
    const color =
      role === 'positive'
        ? '#52f6bb'
        : role === 'negative'
          ? '#ff847a'
          : role === 'shared'
            ? '#ffda67'
            : '#92caff';
    let placed = false;
    for (const dy of [-15, 15, -34, 34, 0]) {
      for (const dx of [0, 38, -38]) {
        const u = Math.max(31, Math.min(width - 31, x + dx)),
          v = Math.max(10, Math.min(width - 10, y + dy));
        if (used.some((a) => Math.abs(a.x - u) < 61 && Math.abs(a.y - v) < 19)) continue;
        used.push({ x: u, y: v });
        labels.push({ id, x, y });
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(u, v);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.fillRect(x - 2, y - 2, 5, 5);
        ctx.fillStyle = '#0b1523';
        ctx.fillRect(u - 29, v - 8, 58, 16);
        ctx.fillStyle = color;
        ctx.fillText(String(id), u, v);
        placed = true;
        break;
      }
      if (placed) break;
    }
  }
  return { labels, pngBase64: canvas.toDataURL('image/png').split(',')[1]! };
}
