import { it, expect, vi } from 'vitest';
import type { PackSource, VoxelPreview } from '@owf/client';
import * as T from 'three';
import { buildVoxels, createVoxelMaterials } from './voxels';
import { TileCache, buildTextures } from './textures';
import { horizonMesh } from './horizon';

const png = 'assets/minecraft/textures/block/stone.png';
const pack: PackSource = {
  key: 'demo',
  name: 'Synthetic',
  edition: 'java',
  paths: new Set([png]),
  read: vi.fn(async () => undefined),
};
const fixture: VoxelPreview = {
  version: 1,
  source: 'java',
  chunks: 1,
  min: [0, 0, 0],
  max: [1, 1, 1],
  secondary: 0,
  palette: [
    { id: 'minecraft:stone', properties: {}, count: 1 },
    { id: 'minecraft:glass', properties: {}, count: 1, layer: 'blend' },
  ],
  pages: [
    {
      at: [0, 0, 0],
      quads: [
        [0, 0, 0, 3, 1, 1, 0],
        [1, 0, 0, 3, 1, 1, 1],
      ],
    },
  ],
};
const image = (frames: number) => ({
  pixels: new Uint8Array(64 * 64 * 4 * frames).fill(frames),
  thumbnail: 'test',
  frames,
});

it('独立视图的语义标记在贴图加载前后均保留，取消标记立即恢复原材质', async () => {
  const pool = createVoxelMaterials();
  pool.cache.set(pack, png, image(1));
  const scene = buildVoxels(fixture, () => {}, undefined, undefined, pool);
  const face = (scene.group.children[0] as T.Mesh).geometry.getAttribute('surface');
  const mark = (x: number) => (x === 0 ? 0xff4242 : undefined);
  scene.tintUnitFaces(mark);
  expect(face.getZ(0)).toBe(4);
  await scene.applyPacks([pack], 256, new AbortController().signal);
  expect(face.getX(0)).toBe(0);
  expect(face.getZ(0)).toBe(4);
  scene.tintUnitFaces(() => undefined);
  expect(face.getZ(0)).toBe(0);
  expect(face.getX(0)).toBe(0);
  scene.tintUnitFaces(mark);
  scene.tintUnitFaces(mark);
  expect(face.getZ(0)).toBe(4);
  scene.dispose();
  pool.dispose();
});

it('材质随视口复用，换窗独立回收网格和纹理，不影响下个窗口或另一视口', async () => {
  const pool = createVoxelMaterials(),
    other = createVoxelMaterials();
  const sharedDispose = vi.spyOn(pool.lit, 'dispose');
  const create = () => buildVoxels(fixture, () => {}, undefined, undefined, pool);
  const old = create();
  old.display('lit');
  const next = create();
  next.display('lit');
  const previous = old.group.children[0] as T.Mesh,
    glass = next.group.children[1] as T.Mesh;
  expect(previous.material).toBe(pool.lit);
  expect((next.group.children[0] as T.Mesh).material).toBe(pool.lit);
  expect(glass.material).toBe(pool.glass);
  expect(pool.glass.transparent).toBe(true);
  expect(pool.glass.depthWrite).toBe(false);
  expect(pool.lit).not.toBe(other.lit);
  const geo = vi.spyOn(previous.geometry, 'dispose');
  pool.cache.set(pack, png, image(1));
  await old.applyPacks([pack], 256, new AbortController().signal);
  const release = vi.spyOn(pool.atlas.value!, 'dispose');
  old.dispose();
  expect(geo).toHaveBeenCalledOnce();
  expect(sharedDispose).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
  expect(pool.atlas.value).toBeNull();
  await next.applyPacks([pack], 256, new AbortController().signal);
  expect(pool.atlas.value?.image.data?.byteLength).toBe(64 * 64 * 4);
  expect(pack.read).not.toHaveBeenCalled();
  next.dispose();
  pool.dispose();
  other.dispose();
  expect(sharedDispose).toHaveBeenCalledOnce();
  expect(pool.cache.get(pack, png)).toBeUndefined();
});

it('纹理 LRU 按包对象隔离、按实际层数分配并在低上限下仅用首帧', async () => {
  const cache = new TileCache(3 * 64 * 64 * 4 + 16);
  cache.set(pack, png, image(2));
  expect(cache.get({ ...pack }, png)).toBeUndefined();
  for (const depth of [1, 128]) {
    const built = await buildTextures(fixture, [pack], depth, new AbortController().signal, cache);
    expect(built.animated).toBe(depth > 1);
    expect(built.pixels.image.data?.byteLength).toBe(Math.min(2, depth) * 64 * 64 * 4);
    expect(built.report.matched).toBe(1);
    expect(built.report.missing).toContain('minecraft:glass');
    built.pixels.dispose();
  }
  cache.set(pack, 'second', image(1));
  expect(cache.get(pack, png)).toBeDefined();
  cache.set(pack, 'third', image(1));
  expect(cache.get(pack, 'second')).toBeUndefined();
  expect(cache.get(pack, png)).toBeDefined();
});

it('分层批次共用远景材质，导航顶面另持不写深度的材质', () => {
  const shared = new T.MeshBasicMaterial({ vertexColors: true });
  const base = { x: 0, y: 15, z: 0, rgb: 0xffaa00 };
  const roof = horizonMesh(
    [{ ...base, faces: Int32Array.of(0, 15, 0, 3, 1, 1, 0xffaa00) }],
    new T.Vector3(),
    shared,
  );
  const top = horizonMesh([base], new T.Vector3(), shared);
  expect(roof.material).toBe(shared);
  expect(roof.material.depthWrite).toBe(true);
  expect(top.material).not.toBe(shared);
  expect(top.material.depthWrite).toBe(false);
  roof.geometry.dispose();
  top.geometry.dispose();
  shared.dispose();
  top.material.dispose();
});
