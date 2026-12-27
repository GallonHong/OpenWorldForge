import * as T from 'three';
import type { buildVoxels } from './voxels';
type World = ReturnType<typeof buildVoxels>;
type Point = [number, number];
/** Place a small number of controls on the actual picked surface. Retain
 * world coordinates across camera moves, rebuild only after geometry changes. */
export function terrainHandles(scene: T.Scene) {
  const group = new T.Group();
  const pins = new T.BufferGeometry(),
    lines = new T.BufferGeometry();
  const markers = new T.Points(
    pins,
    new T.PointsMaterial({
      color: 0xffdb72,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      sizeAttenuation: false,
      size: 9,
    }),
  );
  const halo = new T.Points(
    pins,
    new T.PointsMaterial({
      color: 0x122e37,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      sizeAttenuation: false,
      size: 13,
    }),
  );
  const links = new T.LineSegments(
    lines,
    new T.LineBasicMaterial({
      color: 0x61f3f2,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      depthTest: false,
    }),
  );
  links.renderOrder = 7;
  halo.renderOrder = 8;
  markers.renderOrder = 9;
  group.add(links, halo, markers);
  group.visible = false;
  scene.add(group);
  let last: World | undefined,
    key = '';
  const down = new T.Raycaster();
  down.ray.direction.set(0, -1, 0);
  function show(world: World | undefined, points: Point[] | undefined) {
    if (!world || !points?.length || points.length > 256) {
      group.visible = false;
      last = undefined;
      return;
    }
    const positions = JSON.stringify(points);
    if (positions === key && world === last) return;
    key = positions;
    last = world;
    const draw: T.Vector3[] = [],
      segments: T.Vector3[] = [];
    let prev: T.Vector3 | undefined;
    for (const [x, z] of points) {
      const wx = x + 0.5 - world.anchor.x,
        wz = z + 0.5 - world.anchor.z;
      down.ray.origin.set(wx, world.box.max.y + 2, wz);
      const hit = world.pick(down);
      if (!hit) {
        prev = undefined;
        continue;
      }
      const p = new T.Vector3(wx, hit.at[1] + 1.18 - world.anchor.y, wz);
      if (prev) segments.push(prev, p);
      prev = p;
      draw.push(p);
    }
    for (const [geo, source] of [
      [pins, draw],
      [lines, segments],
    ] as const) {
      geo.dispose();
      geo.setAttribute(
        'position',
        new T.BufferAttribute(new Float32Array(source.flatMap((p) => p.toArray())), 3),
      );
      geo.computeBoundingSphere();
    }
    group.visible = draw.length > 0;
  }
  return {
    show,
    dispose() {
      scene.remove(group);
      pins.dispose();
      lines.dispose();
      markers.material.dispose();
      halo.material.dispose();
      links.material.dispose();
      last = undefined;
    },
  };
}
