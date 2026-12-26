import * as T from 'three';
import { expect, it, vi } from 'vitest';
import type { Quad, VoxelPreview } from '@owf/client';
import { pageIsFar } from './lod';
import { terrainProxy } from './lod-surface';
import { buildVoxels } from './voxels';

function terrain(side = 8): VoxelPreview {
  const quads: Quad[] = [];
  // An exposed, shallow checkerboard. Greedy meshing cannot merge these
  // top faces; each high cell also exposes four short rock faces.
  for (let x = 0; x < 16; x++)
    for (let z = 0; z < 16; z++) {
      const y = 4 + ((x + z) % 2);
      quads.push([x, y, z, 3, 1, 1, 1]);
      if (y === 5) for (const face of [0, 1, 4, 5]) quads.push([x, y, z, face, 1, 1, 1]);
    }
  return {
    version: 1,
    source: 'java',
    chunks: side * side,
    secondary: 0,
    palette: ['air', 'stone', 'water', 'oak_planks'].map((id, i) => ({
      id: 'minecraft:' + id,
      properties: {},
      count: 1,
      layer: i === 2 ? 'blend' : undefined,
    })),
    min: [-64, 0, -64],
    max: [side * 16 - 65, 5, side * 16 - 65],
    pages: Array.from({ length: side * side }, (_, i) => ({
      at: [Math.floor(i / side) - 4, 0, (i % side) - 4],
      quads: [...quads],
    })),
  };
}

function topCamera() {
  const camera = new T.OrthographicCamera(-100, 100, 100, -100, 0.1, 1000);
  camera.position.y = 250;
  camera.up.set(0, 0, -1);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}

it('uses CSS pixel hysteresis and conservative perspective depth per page', () => {
  const position = new T.Vector3();
  const ortho = topCamera();
  expect(pageIsFar(ortho, 700, position, false)).toBe(true);
  expect(pageIsFar(ortho, 800, position, true)).toBe(true);
  expect(pageIsFar(ortho, 800, position, false)).toBe(false);
  ortho.zoom = 1.5;
  ortho.updateProjectionMatrix();
  expect(pageIsFar(ortho, 800, position, true)).toBe(false);
  const camera = new T.PerspectiveCamera(90, 1, 0.1, 500);
  camera.position.z = 100;
  camera.updateMatrixWorld();
  expect(pageIsFar(camera, 600, position, false)).toBe(false);
  expect(pageIsFar(camera, 600, position.setZ(-32), false)).toBe(true);
  expect(pageIsFar(camera, 600, position.setZ(90), true)).toBe(false);
  camera.zoom = 2;
  camera.updateProjectionMatrix();
  expect(pageIsFar(camera, 600, position.setZ(-32), true)).toBe(false);
});

it('preserves adjoining page edges and rejects overhangs, gaps, and structures', () => {
  const world = terrain(1);
  const quads = world.pages[0]!.quads;
  const proxy = terrainProxy(quads, world.palette)!;
  expect(proxy.length).toBeLessThan(quads.length);
  const tops = proxy.filter((q) => q[3] === 3);
  const coverage = new Uint8Array(256);
  for (const [x, y, z, , depth, width] of tops)
    for (let a = x; a < x + width; a++)
      for (let b = z; b < z + depth; b++) {
        coverage[a * 16 + b] = coverage[a * 16 + b]! + 1;
        if (a === 0 || a === 15 || b === 0 || b === 15) expect(y).toBe(4 + ((a + b) % 2));
      }
  expect(coverage.every((n) => n === 1)).toBe(true);
  for (const obstruction of [
    [3, 9, 3, 2, 1, 1, 1],
    [3, 7, 3, 3, 1, 1, 1],
    [3, 7, 3, 3, 1, 1, 3],
  ] as Quad[])
    expect(terrainProxy([...quads, obstruction], world.palette)).toBeNull();
  const gap = quads.filter(([x, , z]) => x !== 3 || z !== 3);
  expect(
    terrainProxy(gap, world.palette)!.some(
      ([x, , z, f, d, w]) => f === 3 && x <= 3 && x + w > 3 && z <= 3 && z + d > 3,
    ),
  ).toBe(false);
});

it('submits fewer triangles at 128², keeps original picks and releases both levels', () => {
  const world = terrain();
  const model = buildVoxels(world, () => {});
  const mesh = model.group.children[0] as T.Mesh;
  const full = mesh.geometry;
  const camera = topCamera();
  const invalidated = vi.fn();
  const far = model.updateLod(camera, 540, true, invalidated);
  expect(far.total).toBe(64);
  expect(far.simplified).toBe(64);
  expect(far.fullTriangles).toBe(98304);
  expect(far.visibleTriangles).toBeLessThan(far.fullTriangles * 0.6);
  expect(invalidated).toHaveBeenCalled();
  const proxy = mesh.geometry;
  expect(proxy).not.toBe(full);
  const ray = new T.Raycaster(new T.Vector3(-61.5, 30, -61.5), new T.Vector3(0, -1, 0));
  expect(ray.intersectObject(mesh)[0]!.point.y).toBe(6);
  expect(model.target(ray)?.at).toEqual([-62, 4, -62]);
  expect(model.pick(ray)).toMatchObject({ at: [-62, 4, -62], face: 3, state: 1 });
  // Three calls these only around the colour pass, after shadow rendering.
  const original = proxy.drawRange.count;
  Reflect.apply(mesh.onBeforeRender, mesh, []);
  expect(proxy.drawRange.count / 3).toBe(far.visibleTriangles / 64);
  Reflect.apply(mesh.onAfterRender, mesh, []);
  expect(proxy.drawRange.count).toBe(original);
  camera.zoom = 3;
  camera.updateProjectionMatrix();
  expect(model.updateLod(camera, 540, true)).toEqual({
    ...far,
    simplified: 0,
    visibleTriangles: far.fullTriangles,
  });
  expect(mesh.geometry).toBe(full);
  expect(model.pick(ray)?.at).toEqual([-62, 4, -62]);
  camera.zoom = 1;
  camera.updateProjectionMatrix();
  expect(model.updateLod(camera, 540, true)).toEqual(far);
  expect(mesh.geometry).toBe(proxy);
  expect(model.updateLod(camera, 540, false).simplified).toBe(0);
  expect(mesh.geometry).toBe(full);
  const dispose = vi.fn();
  full.addEventListener('dispose', dispose);
  proxy.addEventListener('dispose', dispose);
  model.dispose();
  expect(dispose).toHaveBeenCalledTimes(2);
});

it('keeps small scenes untouched and never simplifies double-sided water', () => {
  const small = buildVoxels(terrain(1), () => {});
  expect(small.updateLod(topCamera(), 50, true).simplified).toBe(0);
  small.dispose();
  const world = terrain(3);
  for (const page of world.pages) page.quads.push([2, 8, 2, 3, 1, 1, 2]);
  const model = buildVoxels(world, () => {});
  model.display('lit');
  const [solid, water] = model.group.children as T.Mesh[];
  const full = solid!.geometry;
  const stats = model.updateLod(topCamera(), 200, true);
  expect(stats.total).toBe(9);
  expect(stats.simplified).toBe(9);
  expect(solid!.geometry).toBe(full);
  expect(water!.geometry.getIndex()!.count).toBe(6);
  const ray = new T.Raycaster(new T.Vector3(-21.5, 7, -21.5), new T.Vector3(0, 1, 0));
  expect(model.pick(ray)?.state).toBe(2);
  model.dispose();
});
