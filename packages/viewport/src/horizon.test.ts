import { expect, it } from 'vitest';
import * as T from 'three';
import { horizonMesh } from './horizon';

it('远景仅有真实世界基准下的向上顶面，不写深度，也不参与射线拾取', () => {
  const mesh = horizonMesh(
    [{ x: 29_998_992, y: 66, z: -29_999_008, rgb: 0x123456 }],
    new T.Vector3(29_999_008.5, 60, -29_999_024),
  );
  const p = mesh.geometry.getAttribute('position');
  expect(mesh.geometry.index?.count).toBe(6);
  expect(p.count).toBe(4);
  expect(mesh.geometry.boundingBox?.min.toArray()).toEqual([-16.5, 7, 16]);
  expect(mesh.geometry.boundingBox?.max.toArray()).toEqual([-0.5, 7, 32]);
  expect(mesh.geometry.getAttribute('normal').getY(0)).toBe(1);
  expect(mesh.material.depthWrite).toBe(false);
  const ray = new T.Raycaster(new T.Vector3(-4, 10, 19), new T.Vector3(0, -1, 0));
  expect(ray.intersectObject(mesh)).toHaveLength(0);
  mesh.raycast = T.Mesh.prototype.raycast;
  expect(ray.intersectObject(mesh)).toHaveLength(1);
  mesh.geometry.dispose();
  mesh.material.dispose();
});
