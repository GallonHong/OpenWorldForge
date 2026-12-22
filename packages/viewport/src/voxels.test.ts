import { it, expect } from 'vitest';
import * as T from 'three';
import { locateCell, pageGeometry } from './voxels';
import type { Quad } from '@owf/client';

it('recovers the correct unit block from a large quad on every face', () => {
  for (let face = 0; face < 6; face++) {
    const q: Quad = [0, 0, 0, face, 16, 16, 1];
    const axis = face >> 1;
    q[axis] = 7;
    const geometry = pageGeometry([q], [new T.Color(), new T.Color()]);
    const mesh = new T.Mesh(geometry, new T.MeshBasicMaterial());
    const expected = new T.Vector3(1, 2, 3).setComponent(axis, 7);
    const normal = new T.Vector3().setComponent(axis, face % 2 ? 1 : -1);
    const start = expected.clone().addScalar(0.25).addScaledVector(normal, 4);
    const ray = new T.Raycaster(start, normal.clone().negate());
    const hit = ray.intersectObject(mesh)[0]!;
    expect(hit.face!.normal.dot(normal)).toBe(1);
    const selected = locateCell([-2, 0, 1], q, hit.point);
    expect(selected.local).toEqual(expected.toArray());
    expect(selected.at).toEqual(expected.add(new T.Vector3(-32, 0, 16)).toArray());
    expect(selected.face).toBe(face);
    mesh.material.dispose();
    geometry.dispose();
  }
});
it('keeps a ray on a shared edge inside the rectangle it intersected', () => {
  const q: Quad = [12, 15, 13, 3, 3, 4, 1];
  expect(locateCell([-1, -1, -1], q, new T.Vector3(16, 16, 16)).at).toEqual([-1, -1, -1]);
});
