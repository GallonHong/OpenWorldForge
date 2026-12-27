import { expect, it, vi } from 'vitest';
import type { BrowserTile } from './desktop';
import { WorldLayers } from './world-layers';
import { refine } from './world-profile';
import { fineSlot, restoredFine } from './surface-store';

const color = (id: string) => (id === 'minecraft:stone' ? 0x808080 : 0x33aa55);
function tile(x: number, z: number, profile = true): BrowserTile {
  return {
    chunkX: x,
    chunkZ: z,
    status: 'loaded',
    top: Array(256).fill(8),
    blocks: Array(256).fill('minecraft:stone'),
    ...(profile && {
      bands: Int32Array.from(
        Array.from({ length: 256 }, (_, i) => [i, 0, 2, 1, i, 7, 8, 1]).flat(),
      ),
      profilePalette: ['minecraft:air', 'minecraft:stone'],
    }),
  };
}
const at = (x: number, z: number, profile = true) =>
  Array.from({ length: 9 }, (_, i) =>
    tile(Math.floor(x / 16) + (i % 3) - 1, Math.floor(z / 16) + ((i / 3) | 0) - 1, profile),
  );
const scene = (x = 0, z = 0) => ({
  center: [x, z] as const,
  direction: [0, -1] as const,
  radius: 2,
  budget: 4,
});
const wait = async (l: WorldLayers) =>
  vi.waitFor(() => expect(l.stats.pending).toBe(0), { interval: 5, timeout: 2000 });
it('稀疏工程修订跨负页增删、返回全城视野和撤销只更新实际变化的区块', async () => {
  const scanWindow = vi.fn(async (x: number, z: number, _s: AbortSignal, p?: boolean) =>
    at(x, z, p),
  );
  const l = new WorldLayers(
    { scanWindow },
    color,
    () => {},
    (x, z) => x === -1 && z === -1,
  );
  l.mapView([0, 0], 0.1, 600, 400);
  const changed = [
    [[-1, 8, -1], 'minecraft:air'],
    [[-1, 7, -1], 'minecraft:air'],
    [[-2, 16, -1], 'minecraft:oak_leaves'],
  ] as const;
  l.setOptions({ changed, revision: 2 });
  await wait(l);
  expect(l.tile(-1, -1)?.top.slice(-2)).toEqual(Int32Array.from([16, 2]));
  const before = l.tile(-1, -1);
  l.setOptions({ changed: [...changed].reverse(), revision: 3 });
  await wait(l);
  expect(l.tile(-1, -1)).toBe(before);
  expect(scanWindow).toHaveBeenCalledOnce();
  l.setOptions({ changed: [], revision: 4 });
  await wait(l);
  expect(l.edited(-1, -1)).toBe(false);
  expect(l.tile(-1, -1)).toBeUndefined();
  l.mapView([-8, -8], 4, 600, 400);
  await wait(l);
  expect(l.tile(-1, -1)?.top[255]).toBe(8);
  l.close();
});
it('删除屋顶恢复下层，插入悬空结构与共线删除并存，原始格和调色板保持不变', () => {
  const t = tile(-1, -1);
  const next = refine(
    t,
    color,
    (x, y, z) =>
      x === -1 && z === -1
        ? y >= 7 && y <= 8
          ? 'minecraft:air'
          : y === 12
            ? 'minecraft:oak_log[axis=x]'
            : undefined
        : undefined,
    [7, 12],
  );
  expect(next.top[255]).toBe(12);
  expect(next.top[254]).toBe(8);
  expect(Array.from(next.profile!.spans.slice(-6))).toEqual([0, 2, 0x808080, 12, 12, 0x33aa55]);
  const deleted = refine(
    t,
    color,
    (x, y, z) => (x === -1 && z === -1 && y >= 7 ? 'minecraft:air' : undefined),
    [7, 8],
  );
  expect(deleted.top[255]).toBe(2);
  expect(t.top[255]).toBe(8);
  expect(t.bands?.at(-2)).toBe(8);
});
it('同一个窗口修改只失效目标及邻接明暗，撤销和更换包时重新采样', async () => {
  const scanWindow = vi.fn(async (x: number, z: number, _s: AbortSignal, p?: boolean) =>
    at(x, z, p),
  );
  const layers = new WorldLayers(
    { scanWindow },
    color,
    () => {},
    (x, z) => x >= 0 && x <= 1 && z === 0,
  );
  layers.sceneView(scene());
  await wait(layers);
  expect(scanWindow).toHaveBeenCalledTimes(1);
  const before = layers.tile(1, 0)!;
  const first = layers.fine(before);
  const changed = {
    dirty: [
      [15, 13, 0],
      [15, 13, 0],
    ] as const,
    revision: 1,
    overrides: (x: number, _y: number, z: number) =>
      x === 15 && z === 0 ? 'minecraft:glass' : undefined,
  };
  layers.setOptions(changed);
  expect(layers.tile(0, 0)).toBeUndefined();
  await wait(layers);
  expect(layers.tile(1, 0)).toBe(before);
  expect(layers.tile(0, 0)?.top[15]).toBe(13);
  expect(layers.fine(before)[16]).not.toBe(first[16]);
  layers.setOptions({ ...changed, revision: 2, overrides: () => undefined });
  await wait(layers);
  expect(layers.fine(before)).toEqual(first);
  layers.setOptions({
    ...changed,
    revision: 2,
    overrides: () => undefined,
    packKey: 'other',
    color: () => 0x661133,
  });
  await wait(layers);
  expect(layers.tile(1, 0)).not.toBe(before);
  expect(layers.tile(0, 0)?.rgb[15]).toBe(0x661133);
  layers.close();
  expect(layers.stats.bytes).toBe(0);
});
it('异步返回晚于跳转与关闭，不能把旧地址发布到新镜头，隐藏地图不能夺取三维计划', async () => {
  let release!: () => void;
  const delay = new Promise<void>((done) => (release = done));
  let first = true;
  const scanWindow = vi.fn(async (x: number, z: number, _s: AbortSignal, p?: boolean) => {
    if (first) {
      first = false;
      await delay;
    }
    return at(x, z, p);
  });
  const layers = new WorldLayers(
    { scanWindow },
    color,
    () => {},
    (x, z) => z === 0 && (x === 0 || x === 128),
  );
  layers.sceneView(scene());
  layers.sceneView(scene(2048));
  layers.mapView([0, 0], 1, 160, 160);
  release();
  await wait(layers);
  expect(layers.tile(0, 0)).toBeUndefined();
  expect(layers.tile(128, 0)?.profile).toBeDefined();
  expect(scanWindow.mock.calls[0]![2].aborted).toBe(true);
  layers.close();
  expect(Array.from(layers.visible())).toHaveLength(0);
});
it('高清缓存按完整来源键与坐标复核，丢失或损坏时回源，不能复用为三维几何', async () => {
  const t = refine(tile(0, 0, false), color);
  const key = { x: 0, z: 0, key: 'source-a' };
  const row = { ...t, ...key };
  expect(fineSlot(key)[1]).toBeLessThan(8192);
  expect(restoredFine({ ...key, key: 'source-b' }, row)).toBeUndefined();
  expect(restoredFine(key, { ...row, top: new Int32Array(9) })).toBeUndefined();
  const scanWindow = vi.fn(async (x: number, z: number, _s: AbortSignal, p?: boolean) =>
    at(x, z, p),
  );
  const read = vi.fn(async () => [restoredFine(key, row)!]);
  const l = new WorldLayers(
    { scanWindow },
    color,
    () => {},
    (x, z) => x === 0 && z === 0,
    read,
  );
  l.mapView([1, 1], 8, 400, 300);
  await wait(l);
  expect(l.stats.restored).toBe(1);
  expect(scanWindow).not.toHaveBeenCalled();
  l.sceneView(scene());
  await wait(l);
  expect(l.tile(0, 0)?.profile).toBeDefined();
  expect(scanWindow).toHaveBeenCalledOnce();
  l.close();
  const f = new WorldLayers(
    { scanWindow },
    color,
    () => {},
    (x, z) => x === 0 && z === 0,
    async () => {
      throw Error('disk');
    },
  );
  f.mapView([1, 1], 8, 400, 300);
  await wait(f);
  expect(f.tile(0, 0)?.top[0]).toBe(8);
  expect(scanWindow).toHaveBeenCalledTimes(2);
  f.close();
});
it('十次跨 2048 格往返只取目标窗口，热缓存不持续增长', async () => {
  const scanWindow = vi.fn(async (x: number, z: number, _s: AbortSignal, p?: boolean) =>
    at(x, z, p),
  );
  const layers = new WorldLayers({ scanWindow }, color);
  let peak = 0;
  const times: number[] = [];
  for (let i = 0; i < 21; i++) {
    const start = performance.now();
    layers.sceneView(scene(i % 2 === 0 ? -1024 : 1024, -1));
    await wait(layers);
    const bytes = layers.stats.bytes;
    if (i > 1) times.push(performance.now() - start);
    expect(bytes).toBeLessThanOrEqual(layers.stats.limit);
    if (i > 1) expect(bytes).toBe(peak);
    peak = Math.max(bytes, peak);
  }
  console.log('Synthetic 2 × 5×5 chunks / 10 round trips', {
    reads: layers.stats.reads,
    bytes: peak,
    hotP95ms: times.sort((a, b) => a - b).at(-1),
  });
  expect(scanWindow.mock.calls.length).toBeLessThanOrEqual(18);
  layers.close();
});
it('低预算下优先保留聚焦区块，旧窗口不移除新位置，并回收关闭后的缓存', () => {
  const l = new WorldLayers({ scanWindow: async () => [] }, color);
  l.setBusy(true);
  l.sceneView({ ...scene(), radius: 14 });
  for (let z = -14; z <= 14; z++) for (let x = -14; x <= 14; x++) l.accept(tile(x, z), true);
  expect(l.stats.evicted).toBeGreaterThan(0);
  expect(l.stats.bytes).toBeLessThanOrEqual(4 * 1024 * 1024);
  expect(l.tile(0, 0)?.profile).toBeDefined();
  l.close();
  expect(l.stats.tiles).toBe(0);
});
