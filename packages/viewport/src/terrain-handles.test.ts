import { it, expect } from 'vitest';
import * as T from 'three';
import { terrainHandles } from './terrain-handles';
it('anchors are attached to loaded ground, cached through camera moves and invalidated on a new window', () => {
  const scene = new T.Scene();
  const handles = terrainHandles(scene);
  let count = 0;
  const world = {
    anchor: new T.Vector3(50, 7, 15),
    box: new T.Box3(new T.Vector3(), new T.Vector3(25, 20, 25)),
    pick: (ray: T.Raycaster) => {
      count++;
      return ray.ray.origin.x > 6 ? undefined : { at: [50, 11, 15] };
    },
  } as unknown as NonNullable<Parameters<typeof handles.show>[0]>;
  handles.show(world, [
    [50, 15],
    [53, 15],
    [70, 15],
  ]);
  const points = scene.children[0]!.children[1] as T.Points;
  expect(points.geometry.getAttribute('position').count).toBe(2);
  expect(points.geometry.getAttribute('position').getY(0)).toBeCloseTo(5.18);
  handles.show(world, [
    [50, 15],
    [53, 15],
    [70, 15],
  ]);
  expect(count).toBe(3);
  handles.show({ ...world }, [[50, 15]]);
  expect(count).toBe(4);
  handles.show(world, []);
  expect(scene.children[0]!.visible).toBe(false);
  handles.dispose();
  expect(scene.children).toHaveLength(0);
});
