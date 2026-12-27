/** Bounded reader timings, separate from GPU rendering, holds no world positions. */
export class WorldMetrics {
  private readonly started: number;
  private readonly jumps: number[] = [];
  private readonly paints: number[] = [];
  private count = 0;
  private openMs?: number;
  private firstWindow?: number;
  private firstMap?: number;
  private firstMesh?: number;
  private last?: number;
  constructor(private readonly now = () => performance.now()) {
    this.started = now();
  }
  opened() {
    this.openMs = this.now() - this.started;
  }
  ready(start: number, mesh: boolean) {
    const now = this.now();
    this.last = now - start;
    if (this.firstWindow === undefined) this.firstWindow = now - this.started;
    else {
      this.count++;
      this.jumps.push(this.last);
      if (this.jumps.length > 32) this.jumps.shift();
    }
    if (mesh) this.firstMesh ??= this.last;
  }
  painted(start: number) {
    const now = this.now();
    const first = this.firstMap === undefined;
    this.firstMap ??= now - this.started;
    this.paints.push(now - start);
    if (this.paints.length > 64) this.paints.shift();
    return first;
  }
  snapshot() {
    const rounded = (n: number | undefined) =>
      n === undefined ? undefined : Math.round(n * 10) / 10;
    const p95 = (samples: number[]) =>
      rounded([...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]);
    return {
      openMs: rounded(this.openMs),
      firstWindowMs: rounded(this.firstWindow),
      firstMapMs: rounded(this.firstMap),
      firstMeshMs: rounded(this.firstMesh),
      jumpCount: this.count,
      lastWindowMs: rounded(this.last),
      jumpP95: p95(this.jumps),
      paintP95: p95(this.paints),
    };
  }
}
