import { expect, test, vi } from 'vitest';
import type { BrowserTile, SurfaceRegion } from './desktop';
import { anchoredCenter, SurfaceAtlas, summarize, type Stamp } from './surface-atlas';
import type { SurfaceStore } from './surface-store';
import { planRegion, SurfaceSurvey, type SurveyState } from './survey';

const color = () => 0x16370c;
const tile = (x: number, z: number, id = 'minecraft:oak_planks'): BrowserTile => ({
  chunkX: x,
  chunkZ: z,
  status: 'loaded',
  blocks: Array(256).fill(id),
  top: Array(256).fill(64),
});
const region: SurfaceRegion = {
  region: [-1, -1],
  chunks: [
    [-32, -32],
    [-31, -31],
    [-1, -1],
  ],
  fingerprint: 'abc',
};
const store = () => {
  const byKey = new Map<string, Stamp[]>();
  return {
    async read(k) {
      return byKey.get(k) ?? [];
    },
    async save(k, rows) {
      byKey.set(k, [...(byKey.get(k) ?? []), ...rows]);
    },
    close() {},
  } satisfies SurfaceStore;
};
function runner(
  r: SurfaceRegion,
  scan: (x: number, z: number, s: AbortSignal) => Promise<BrowserTile[]>,
  cache: SurfaceStore,
  update: (s: SurveyState) => void,
) {
  const t = new SurfaceSurvey(
    {
      async surfaceIndex(signal, cb) {
        signal.throwIfAborted();
        await cb?.(r);
        return [r];
      },
      scanWindow: scan,
    },
    color,
    update,
    async () => cache,
  );
  t.configure(false, 'fast');
  return t;
}
function windowAt(x: number, z: number) {
  return Array.from({ length: 9 }, (_, i) =>
    tile(Math.floor(x / 16) + (i % 3) - 1, Math.floor(z / 16) + Math.floor(i / 3) - 1),
  );
}
test('overview retains colour, groups neighbouring roofs across negative seams and ignores flat grass', () => {
  const atlas = new SurfaceAtlas(1);
  const grass = summarize(tile(2, 1, 'minecraft:grass_block'), color);
  expect(grass.evidence).toBe(0);
  const roof = summarize(tile(-1, -1), color);
  expect(roof.rgb[0]).toBe(0x16370c);
  atlas.add(-1, -1, roof);
  atlas.add(-1, -1, roof);
  atlas.add(0, 0, summarize(tile(0, 0), color));
  expect(atlas.count).toBe(2);
  expect(atlas.hotspots()).toHaveLength(1);
  expect(atlas.hotspots()[0]).toMatchObject({ x: -8, z: -8 });
  expect(atlas.sheets.get('-1,-1')?.detail).toBeUndefined();
  expect(atlas.sheets.get('-1,-1')?.has(1023)).toBe(true);
  expect(atlas.sheets.get('0,0')?.has(0)).toBe(true);
});
test('partial checkpoints never claim unknown slots and restore only matching content', async () => {
  const atlas = new SurfaceAtlas();
  const old = summarize(tile(-32, -32), color);
  expect(
    planRegion(region, [old, old, { ...old, index: 1023, rgb: new Uint32Array(1) }], atlas).size,
  ).toBe(2);
  const disk = store();
  const centers: number[][] = [];
  const scan = async (x: number, z: number) => {
    centers.push([x, z]);
    return windowAt(x, z);
  };
  let s: SurveyState | undefined;
  const run = async (r: SurfaceRegion) => runner(r, scan, disk, (v) => (s = v)).run();
  await run(region);
  expect(centers).toEqual([
    [-8, -8],
    [-488, -488],
  ]);
  expect(s).toMatchObject({ done: 3, total: 3, failed: 0, restored: 0, finished: true });
  await run(region);
  expect(centers.length).toBe(2);
  expect(s).toMatchObject({ done: 3, restored: 3 });
  await run({ ...region, fingerprint: 'different' });
  expect(centers.length).toBe(4);
  expect(s).toMatchObject({ done: 3, restored: 0 });
});

test('rebuilds cached barrier tops once and restores only the marker-free surface revision', async () => {
  const disk = store();
  const stale = region.chunks.map(([x, z]) => summarize(tile(x, z, 'minecraft:barrier'), color));
  await disk.save('v3/main/abc/-1,-1', stale);
  const scan = vi.fn(async (x: number, z: number) => windowAt(x, z));
  let restored = 0;
  const run = () => runner(region, scan, disk, (state) => (restored = state.restored)).run();
  await run();
  expect(restored).toBe(0);
  expect(scan).toHaveBeenCalledTimes(2);
  expect(await disk.read('v4/main/abc/-1,-1')).toHaveLength(3);
  await run();
  expect(restored).toBe(3);
  expect(scan).toHaveBeenCalledTimes(2);
});

test('foreground interrupts the background window without losing it and pause really waits', async () => {
  let calls = 0;
  let s: SurveyState | undefined;
  const t = runner(
    region,
    async (x, z, signal) => {
      calls++;
      if (calls === 1) {
        t.setFocus([0, 0], true);
        t.configure(true, 'fast');
        setTimeout(() => {
          t.setFocus([-490, -490]);
          t.configure(false, 'fast');
        }, 10);
        signal.throwIfAborted();
      }
      return windowAt(x, z);
    },
    store(),
    (v) => (s = v),
  );
  await t.run();
  expect(calls).toBe(3);
  expect(s).toMatchObject({ finished: true, done: 3, failed: 0 });
});
test('decode failures and storage pressure do not advance the successful count', async () => {
  const disk = store();
  disk.save = async () => {
    throw Error('quota');
  };
  let s: SurveyState | undefined;
  const t = runner(
    region,
    async (x, z) => (x === -8 ? [] : windowAt(x, z)),
    disk,
    (v) => (s = v),
  );
  await t.run();
  expect(s).toMatchObject({ finished: true, total: 3, done: 2, failed: 1, volatile: true });
});
test('fractional zoom keeps the terrain under the cursor at a negative region boundary', () => {
  const v = anchoredCenter([-513, 511], [128, -35], 0.5, 3.2);
  expect(v[0] + 128 / 3.2).toBeCloseTo(-513 + 128 / 0.5);
  expect(v[1] - 35 / 3.2).toBeCloseTo(511 - 35 / 0.5);
});

test('focus protects a sheet while indexing, and a revisit refines only observed chunks', () => {
  const atlas = new SurfaceAtlas(2);
  const stamp = summarize(tile(-32, -32), color);
  const detail = { ...stamp, rgb: stamp.rgb.slice(), restricted: true };
  detail.rgb[0] = 0xff0022;
  atlas.focus([-1, -512]);
  atlas.index(-1, -1, new Set([0, 1, 2]), false, 'verified');
  atlas.add(-1, -1, detail);
  atlas.add(-1, -1, { ...stamp, index: 1 });
  atlas.add(0, 0, stamp);
  atlas.add(1, 0, stamp);
  const first = atlas.sheets.get('-1,-1')!;
  const pixels = first.detail!.slice();
  expect(atlas.sheets.get('1,0')!.detail).toBeUndefined();
  // Even though the cold page was indexed later, evict it before a visited page.
  atlas.focus([1024, 0]);
  atlas.add(2, 0, stamp);
  expect(atlas.sheets.get('0,0')!.detail).toBeUndefined();
  expect(first.detail).toBeDefined();
  // Revisit the oldest page to move it to the end of the LRU.
  atlas.focus([-1, -512]);
  atlas.focus([1536, 0]);
  atlas.add(3, 0, stamp);
  expect(atlas.sheets.get('2,0')!.detail).toBeUndefined();
  expect(first.detail).toBeDefined();
  atlas.focus([2048, 0]);
  atlas.add(4, 0, stamp);
  expect(first.detail).toBeUndefined();
  const peaks = atlas.hotspots().slice();
  expect(atlas.focus([-1, -512])).toBe('verified');
  expect(atlas.restoreDetail('old-source', [detail])).toBe(false);
  expect(atlas.restoreDetail('verified', [detail, { ...stamp, index: 2 }])).toBe(true);
  expect(first.detail).toEqual(pixels);
  expect(first.status.slice(0, 3)).toEqual(new Uint8Array([5, 2, 1]));
  expect(first.tops[0]).toBe(64);
  expect(atlas.count).toBe(7);
  expect(atlas.restricted).toBe(1);
  expect(atlas.hotspots()).toEqual(peaks);
  expect([...atlas.sheets.values()].filter((s) => s.detail)).toHaveLength(2);
});

async function cachedSurvey() {
  const stamp = summarize(tile(0, 0), color);
  stamp.rgb[0] = 0xff0022;
  const rows = [stamp];
  const read = vi.fn(async (_key: string) => rows);
  const close = vi.fn();
  const update = vi.fn((_state: SurveyState) => {});
  const scanWindow = vi.fn(async () => []);
  let focus: (() => readonly [number, number]) | undefined;
  const task = new SurfaceSurvey(
    {
      async surfaceIndex(_signal, cb, at) {
        focus = at;
        for (let x = 95; x >= -3; x--) {
          await cb?.({ region: [x, -1], chunks: [[x * 32, -32]], fingerprint: 'world-' + x });
        }
        return [];
      },
      scanWindow,
    },
    color,
    update,
    async () => ({ read, save: vi.fn(), close }),
  );
  task.setFocus([0, -1]);
  await task.run();
  expect(focus?.()).toEqual([0, -1]);
  expect(update.mock.lastCall![0]).toMatchObject({ done: 99, restored: 99, finished: true });
  expect(scanWindow).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  const keys = read.mock.calls.map(([key]) => key);
  read.mockClear();
  return { task, rows, read, close, update, keys, focus };
}
test('finished survey can retry a failed cache read and restore using the exact indexed key', async () => {
  const { task, read, close, update, keys, focus } = await cachedSurvey();
  const sheet = task.atlas.sheets.get('-1,-1')!;
  const coarse = sheet.colors.slice();
  read.mockRejectedValueOnce(Error('temporary read failure'));
  task.setFocus([-1, -1]);
  await Promise.resolve();
  expect(focus?.()).toEqual([-1, -1]);
  expect(sheet.detail).toBeUndefined();
  expect(sheet.colors).toEqual(coarse);
  task.setFocus([-1, -1]);
  await Promise.resolve();
  expect(read.mock.calls).toEqual([[keys[96]], [keys[96]]]);
  expect(sheet.detail?.slice(0, 4)).toEqual(new Uint8ClampedArray([255, 0, 34, 255]));
  expect([...task.atlas.sheets.values()].filter((s) => s.detail)).toHaveLength(96);
  expect(update.mock.lastCall![0]).toMatchObject({
    done: 99,
    restored: 99,
    failed: 0,
    finished: true,
  });
  task.close();
  expect(close).toHaveBeenCalledTimes(1);
});
test('rapid navigation collapses queued detail reads and ignores late data after close', async () => {
  const { task, read, close, rows, keys, update } = await cachedSurvey();
  const pending: ((r: Stamp[]) => void)[] = [];
  read.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
  task.setFocus([-1, -1]);
  task.setFocus([-513, -1]);
  task.setFocus([-1025, -1]);
  expect(read).toHaveBeenCalledTimes(1);
  pending[0]!(rows);
  await Promise.resolve();
  expect(read.mock.calls).toEqual([[keys[96]], [keys[98]]]);
  expect(task.atlas.sheets.get('-1,-1')!.detail).toBeUndefined();
  update.mockClear();
  task.close();
  pending[1]!(rows);
  await Promise.resolve();
  expect(task.atlas.sheets.get('-3,-1')!.detail).toBeUndefined();
  expect(update).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});

test('unread or unsupported chunks stay local and retry only requests missing windows', async () => {
  const disk = store();
  let bad = true,
    latest: SurveyState | undefined;
  const scan = vi.fn(async (x: number, z: number) =>
    windowAt(x, z).map((t) =>
      bad && t.chunkX === -1 && t.chunkZ === -1
        ? { ...t, status: 'unsupported' as const, diagnostic: 'unsupported legacy section' }
        : t,
    ),
  );
  const task = runner(region, scan, disk, (v) => (latest = v));
  await task.run();
  expect(latest).toMatchObject({ done: 2, failed: 1, total: 3, finished: true });
  expect(task.atlas.nearestGap([-480, -480])).toEqual([-8, -8]);
  expect(task.atlas.sheets.get('-1,-1')?.status[0]).toBe(2);
  scan.mockClear();
  bad = false;
  await task.retry();
  expect(scan).toHaveBeenCalledOnce();
  expect(scan.mock.calls[0]?.slice(0, 2)).toEqual([-8, -8]);
  expect(latest).toMatchObject({ done: 3, failed: 0, total: 3, finished: true });
  expect(task.atlas.nearestGap([0, 0])).toBeUndefined();
  task.close();
});
test('cancel ignores the in-flight late response and allows retry in the same source', async () => {
  let latest: SurveyState | undefined;
  let first = true;
  const t = runner(
    region,
    async (x, z, signal) => {
      if (first) {
        first = false;
        t.cancel();
        expect(signal.aborted).toBe(true);
      }
      return windowAt(x, z);
    },
    store(),
    (v) => (latest = v),
  );
  await t.run();
  expect(latest).toMatchObject({ done: 0, cancelled: true });
  await t.retry();
  expect(latest).toMatchObject({ done: 3, failed: 0, cancelled: false, finished: true });
  t.close();
});

test('overlaps bounded independent reads, checkpoints exactly once and ignores late paused slots', async () => {
  const sample: SurfaceRegion = {
    region: [0, 0],
    fingerprint: 'slots',
    chunks: Array.from({ length: 10 }, (_, i) => [i * 3, 1]),
  };
  let running = 0,
    peak = 0,
    paused = false;
  const saved = new Set<number>();
  const disk = store(),
    write = disk.save;
  disk.save = async (key, stamps) => {
    for (const item of stamps) {
      expect(saved.has(item.index)).toBe(false);
      saved.add(item.index);
    }
    await write(key, stamps);
  };
  let state: SurveyState | undefined;
  const task = runner(
    sample,
    async (x, z) => {
      peak = Math.max(++running, peak);
      if (!paused && running === 3) {
        paused = true;
        task.configure(true, 'fast');
        setTimeout(() => task.configure(false, 'normal'), 6);
      }
      await new Promise((resolve) => setTimeout(resolve, 1));
      running--;
      return windowAt(x, z);
    },
    disk,
    (s) => (state = s),
  );
  await task.run();
  expect(peak).toBe(3);
  expect(state).toMatchObject({ done: 10, total: 10, failed: 0, finished: true, volatile: false });
  expect(saved.size).toBe(10);
  task.close();
});

test('reports coordinates on a stalled read and clears them after completion', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    let state: SurveyState | undefined;
    const task = runner(
      { ...region, chunks: [[-1, -1]] },
      async (x, z) => {
        await new Promise((resolve) => setTimeout(resolve, 4200));
        return windowAt(x, z);
      },
      store(),
      (s) => (state = s),
    );
    const finish = task.run();
    await vi.advanceTimersByTimeAsync(3400);
    expect(state).toMatchObject({ done: 0, waiting: 'reading', readingAt: [-8, -8] });
    await vi.advanceTimersByTimeAsync(900);
    await finish;
    expect(state).toMatchObject({
      done: 1,
      finished: true,
      waiting: undefined,
      readingAt: undefined,
    });
    task.close();
  } finally {
    vi.useRealTimers();
  }
});

test('a long pan releases the old read and prioritizes the destination before background work', async () => {
  const starts: number[][] = [];
  let state: SurveyState | undefined;
  const task = runner(
    region,
    async (x, z, signal) => {
      starts.push([x, z]);
      if (starts.length === 1) {
        task.setFocus([-488, -488]);
        expect(signal.aborted).toBe(true);
        signal.throwIfAborted();
      }
      return windowAt(x, z);
    },
    store(),
    (value) => (state = value),
  );
  await task.run();
  expect(starts).toEqual([
    [-8, -8],
    [-488, -488],
    [-8, -8],
  ]);
  expect(state).toMatchObject({ done: 3, total: 3, failed: 0 });
  task.close();
});
