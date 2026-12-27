export type TrailPoint = [number, number];
// Retain bends with a residual arc length. Event density does not change the
// point spacing on a straight run. Never silently truncate a long stroke.
export class TerrainTrail {
  readonly samples: TrailPoint[] = [];
  private last: TrailPoint;
  private readonly step: number;
  private remaining: number;
  constructor(start: TrailPoint, radius: number) {
    this.last = start;
    this.samples.push(start);
    this.step = Math.max(0.5, Math.min(2, radius / 3));
    this.remaining = this.step;
  }
  private append(point: TrailPoint) {
    if (this.samples.length >= 4096) throw Error('笔划超过 4,096 个采样点，请分段绘制。');
    this.samples.push(point);
  }
  add(next: TrailPoint) {
    const [x, z] = this.last,
      dx = next[0] - x,
      dz = next[1] - z;
    const length = Math.hypot(dx, dz);
    if (!Number.isFinite(length)) throw Error('地形笔划坐标无效');
    if (length === 0) return;
    let d = this.remaining;
    for (; d <= length; d += this.step) this.append([x + (dx * d) / length, z + (dz * d) / length]);
    this.remaining = d - length;
    this.last = next;
  }
  finish(end: TrailPoint) {
    this.add(end);
    const last = this.samples.at(-1)!;
    if (Math.hypot(last[0] - end[0], last[1] - end[1]) > 1e-5) this.append(end);
    return this.samples;
  }
}
