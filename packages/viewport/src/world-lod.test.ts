import { expect, it } from 'vitest';
import * as T from 'three';
import { refine } from '../../client/src/world-browser/world-profile';
import { buildFaces, worldLevel, WorldMeshes, type LayerCamera } from './world-lod';
import { horizonMesh, horizonPoint, handoffHorizon, horizonBytesPerFace } from './horizon';
import { meanColor, topPattern } from './world-colors';
import type { FineTile } from '../../client/src/world-browser/world-profile';

function bridge(x: number) {
  const bands: number[] = [];
  for (let i = 0; i < 256; i++) {
    bands.push(i, -3, -1, 1, i, 0, 0, 2);
    if (i >> 4 >= 4 && i >> 4 < 9) bands.push(i, 5, 6, 3);
  }
  const palette = ['air', 'stone', 'water', 'oak'];
  return refine(
    {
      chunkX: x,
      chunkZ: -1,
      status: 'loaded',
      top: Array.from({ length: 256 }, (_, i) => (i >= 64 && i < 144 ? 6 : 0)),
      blocks: Array(256).fill('water'),
      bands: Int32Array.from(bands),
      profilePalette: palette,
    },
    (id) => [0, 0x999999, 0x3377ee, 0x803310][palette.indexOf(id)]!,
  );
}
const camera: LayerCamera = { perspective: false, pixels: 8, eye: [0, 30, 0], target: [0, 0, 0] };
it('跨负坐标迁移用新原点重建空出的 3×3，拒绝新窗口覆盖、换源、换层、修订或跳远', () => {
  const cache = new WorldMeshes();
  const tiles = [-3, -2, -1, 0, 1, 2, 3].map(bridge);
  const lookup = (x: number, z: number) => (z === -1 ? tiles[x + 3] : undefined);
  const previous = tiles
    .filter((t) => Math.abs(t.x) > 1)
    .map((t) => cache.resolve(t, lookup, camera, true)!);
  const initial = { source: 's', dimension: 'overworld', revision: 1, center: [0, 0] as const };
  const next = { ...initial, center: [-1, 0] as const };
  const collect = (cx: number, cz: number) =>
    cache.bridge(cx, cz, 0, 0, 4, previous, lookup, camera, true, 2000);
  const carried = handoffHorizon(initial, next, collect);
  expect(carried.map((v) => v.x).sort((a, b) => a - b)).toEqual([-48, 16, 32, 48]);
  const origin = new T.Vector3(-17.5, 13, 7);
  const mesh = horizonMesh(carried, origin);
  const ray = new T.Raycaster(new T.Vector3(16.5, 20, -10).sub(origin), new T.Vector3(0, -1, 0));
  expect(horizonPoint(mesh, ray, origin)).toEqual([16, 6, -10]);
  expect(ray.intersectObject(mesh)).toHaveLength(0);
  const bytes = Object.values(mesh.geometry.attributes).reduce(
    (n, a) => n + a.array.byteLength,
    mesh.geometry.index!.array.byteLength,
  );
  expect(bytes).toBe(carried.reduce((n, t) => n + (t.faces!.length / 7) * horizonBytesPerFace, 0));
  for (const update of [
    { source: 'new' },
    { revision: 2 },
    { dimension: 'nether' },
    { center: [4, 0] as const },
  ]) {
    expect(handoffHorizon(initial, { ...next, ...update }, collect)).toEqual([]);
  }
  mesh.geometry.dispose();
  mesh.material.dispose();
});
it('天际线保留一格改色的屋顶，撤销后恢复原颜色，不扩散到 4×4 相邻列', () => {
  const original = bridge(0);
  const source = original.profile!;
  const bands: number[] = [];
  for (let i = 0; i < 256; i++)
    for (let p = source.start[i]!; p < source.start[i + 1]!; p += 3)
      bands.push(i, source.spans[p]!, source.spans[p + 1]!, 1);
  const input = {
    chunkX: 0,
    chunkZ: -1,
    status: 'loaded' as const,
    top: [...original.top],
    blocks: Array(256).fill('stone'),
    bands: Int32Array.from(bands),
    profilePalette: ['air', 'stone'],
  };
  const color = (name: string) => (name === 'gold' ? 0xffff00 : 0x777777);
  const edited = refine(input, color, undefined, [6, 6], new Map([[85, [[6, 'gold']]]]));
  const restored = refine(input, color);
  for (const tile of [edited, restored]) {
    const faces = buildFaces(tile, () => undefined, 'skyline')!;
    const patches = [];
    for (let p = 0; p < faces.length; p += 7)
      if (faces[p + 3] === 3 && faces[p + 6] === 0xffff00) patches.push([...faces.slice(p, p + 6)]);
    expect(patches).toEqual(tile === edited ? [[5, 6, -11, 3, 1, 1]] : []);
  }
});
it('跨零坐标连续高架保留桥下、水面、立面和底面，远景仅能定位', () => {
  const left = bridge(-1),
    right = bridge(0);
  const lookup = (x: number, z: number) =>
    z === -1 ? (x === 0 ? right : x === -1 ? left : undefined) : undefined;
  for (const level of ['skyline', 'neighbourhood'] as const) {
    const faces = buildFaces(left, lookup, level)!;
    for (let i = 0; i < faces.length; i += 7)
      expect(faces[i + 3] === 1 && faces[i] === -1).toBe(false);
    const anchor = new T.Vector3(-7.5, 1, -3);
    const mesh = horizonMesh(
      [left, right].map((t) => ({
        x: 0,
        y: 0,
        z: 0,
        rgb: 0,
        faces: buildFaces(t, lookup, level)!,
      })),
      anchor,
    );
    const hit = (at: number[], direction: number[]) => {
      const ray = new T.Raycaster(new T.Vector3(...at).sub(anchor), new T.Vector3(...direction));
      expect(ray.intersectObject(mesh)).toEqual([]);
      return horizonPoint(mesh, ray, anchor);
    };
    expect(hit([-1.2, 25, -10], [0, -1, 0])).toEqual([-2, 6, -10]);
    expect(hit([0.5, 3, -10], [0, 1, 0])).toEqual([0, 5, -10]);
    expect(hit([0.5, 3, -10], [0, -1, 0])).toEqual([0, 0, -10]);
    expect(hit([0.5, 3, -15], [0, 0, 1])).toBeUndefined();
    expect(hit([0.5, 5.3, -15], [0, 0, 1])).toEqual([0, 5, -12]);
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
});
it('正交和透视按投影尺寸迟滞切换，关闭自动时使用分材质层', () => {
  const t = bridge(-1),
    cache = new WorldMeshes(),
    lookup = () => undefined;
  const middle = cache.resolve(t, lookup, camera, true)!;
  expect(middle.level).toBe('neighbourhood');
  expect(cache.resolve(t, lookup, { ...camera, pixels: 4 }, true)).toBe(middle);
  const far = cache.resolve(t, lookup, { ...camera, pixels: 3 }, true)!;
  expect(far.level).toBe('skyline');
  expect(far.faces.length).toBeLessThan(middle.faces.length);
  expect(cache.resolve(t, lookup, { ...camera, pixels: 4 }, true)).toBe(far);
  expect(cache.resolve(t, lookup, { ...camera, pixels: 2 }, false)!.level).toBe('neighbourhood');
  expect(worldLevel({ ...camera, perspective: true }, [250, 1, 0])).toBe('skyline');
  expect(worldLevel({ ...camera, perspective: true }, [1, 1, 0])).toBe('neighbourhood');
  const neighbor = bridge(0);
  const before = cache.resolve(t, lookup, camera, true)!;
  const after = cache.resolve(t, (x) => (x === 0 ? neighbor : undefined), camera, true)!;
  expect(after.faces.length).toBeLessThan(before.faces.length);
  expect(cache.bytes).toBe(after.faces.byteLength);
  cache.limit = 0;
  cache.trim();
  expect(cache.bytes).toBe(0);
});
it('当前资源包顶面忽略镂空、后续帧与已烘焙色的重复染色', () => {
  expect(meanColor(Uint8Array.from([10, 20, 30, 0]))).toBeUndefined();
  expect(meanColor(Uint8Array.from([255, 255, 255, 255, 0, 0, 0, 0]), 'grass')).toBe(0x91bd59);
  const pixels = new Uint8Array(64 * 64 * 8).fill(255);
  for (let i = 0; i < 64 * 64 * 4; i += 4) {
    pixels[i] = 17;
    pixels[i + 1] = 42;
  }
  expect(meanColor(pixels, 'grass')).toBe(0x112aff);
  pixels.fill(0, 0, 8 * 64 * 4);
  for (let x = 0; x < 64 * 8; x++) pixels[x * 4 + 3] = 255;
  expect(topPattern(pixels, 0)?.rgb[0]).toBe(0);
  expect(topPattern(pixels, 1)?.rgb[7]).toBe(0);
  expect(topPattern(pixels, 1)?.rgb[0]).toBe(0x112aff);
});

it('相同视距下虚拟 1024² 与 4096² 底图仅为视野内区块生成几何，跨区热返回复用简模', () => {
  const run = (size: number) => {
    const clip = size / 32;
    const cache = new WorldMeshes(8 * 1024 * 1024);
    const tiles = new Map<string, FineTile>();
    const lookup = (x: number, z: number) => tiles.get(x + ',' + z);
    const take = (center: number) => {
      const visible: FineTile[] = [];
      for (let x = center - 12; x <= center + 12; x++)
        for (let z = -12; z <= 12; z++) {
          if (x < -clip || x >= clip || z < -clip || z >= clip) continue;
          let t = lookup(x, z);
          if (!t) {
            t = bridge(x);
            t.z = z;
            tiles.set(x + ',' + z, t);
          }
          if (Math.abs(x - center) > 1 || Math.abs(z) > 1) visible.push(t);
        }
      return visible.map((t) => cache.resolve(t, lookup, { ...camera, pixels: 2 }, true)!);
    };
    const start = performance.now();
    const first = take(0);
    const cold = performance.now() - start;
    const triangles = first.reduce((n, t) => n + (t.faces.length / 7) * 2, 0);
    expect(first.length).toBe(616);
    expect(tiles.size).toBe(625);
    const coldBytes = cache.bytes;
    if (size === 4096) {
      const west = take(-64),
        east = take(64);
      const settled = cache.bytes;
      for (let i = 0; i < 10; i++) {
        expect(take(-64).every((v, n) => v === west[n])).toBe(true);
        expect(take(64).every((v, n) => v === east[n])).toBe(true);
        expect(cache.bytes).toBe(settled);
      }
      expect(tiles.size).toBe(1875);
      expect(cache.bytes).toBeLessThanOrEqual(cache.limit);
    }
    console.log('Synthetic bridge CPU geometry', {
      size,
      coldMs: cold,
      triangles,
      coldBytes,
      finalBytes: cache.bytes,
    });
    return { triangles, coldBytes };
  };
  expect(run(1024)).toEqual(run(4096));
});
