import * as T from 'three';
import { pageGeometry } from './voxels';
import type { DrawQuad } from './shapes';
import type { XYZ } from '@owf/client';

// Navigation-only chunk tops. Keep these outside the exact voxel scene graph,
// selection bounds, LOD page statistics, CPU ray batches and shadow maps.
export type HorizonTile = {
  x: number;
  y: number;
  z: number;
  rgb: number;
  /** World-space voxel faces in DrawQuad order, final lane is packed RGB. */
  faces?: Int32Array;
};

export function horizonMesh(tiles: readonly HorizonTile[], origin: T.Vector3) {
  const colors: T.Color[] = [];
  const quads: DrawQuad[] = [];
  const keys = new Map<number, number>();
  function color(rgb: number) {
    let i = keys.get(rgb);
    if (i === undefined) {
      i = colors.length;
      keys.set(rgb, i);
      colors.push(new T.Color(rgb));
    }
    return i;
  }
  const solid = tiles.some((t) => t.faces !== undefined);
  for (const { x, y, z, rgb, faces } of tiles) {
    // Never mix fallback sheets into the depth buffer of true layered geometry.
    if (!faces) {
      if (!solid) quads.push([x - origin.x, y - origin.y, z - origin.z, 3, 16, 16, color(rgb)]);
      continue;
    }
    for (let i = 0; i < faces.length; i += 7)
      quads.push([
        faces[i]! - origin.x,
        faces[i + 1]! - origin.y,
        faces[i + 2]! - origin.z,
        faces[i + 3]!,
        faces[i + 4]!,
        faces[i + 5]!,
        color(faces[i + 6]!),
      ]);
  }
  const mesh = new T.Mesh(
    pageGeometry(quads, colors),
    new T.MeshBasicMaterial({ vertexColors: true, depthWrite: solid }),
  );
  // A tall cached roof must never cover a real selectable face.
  mesh.renderOrder = -1;
  mesh.raycast = () => {};
  return mesh;
}

// Explicit navigation query only. No block id or editable hit is returned.
export function horizonPoint(
  mesh: ReturnType<typeof horizonMesh> | undefined,
  ray: T.Raycaster,
  origin: T.Vector3,
): XYZ | undefined {
  if (!mesh?.material.depthWrite) return;
  const hits: T.Intersection[] = [];
  T.Mesh.prototype.raycast.call(mesh, ray, hits);
  const hit = hits.reduce<T.Intersection | undefined>(
    (a, b) => (a && a.distance <= b.distance ? a : b),
    undefined,
  );
  if (!hit?.face) return;
  return hit.point.clone().add(origin).addScaledVector(hit.face.normal, -0.0001).floor().toArray();
}
