import * as T from 'three';
import { pageGeometry } from './voxels';
import type { DrawQuad } from './shapes';

// Navigation-only chunk tops. Keep these outside the exact voxel scene graph,
// selection bounds, LOD page statistics, CPU ray batches and shadow maps.
export type HorizonTile = { x: number; y: number; z: number; rgb: number };

export function horizonMesh(tiles: readonly HorizonTile[], origin: T.Vector3) {
  const colors: T.Color[] = [];
  const quads = tiles.map(({ x, y, z, rgb }, i): DrawQuad => {
    colors.push(new T.Color(rgb));
    // Subtract in world precision before sending local coordinates to the GPU.
    return [x - origin.x, y - origin.y, z - origin.z, 3, 16, 16, i];
  });
  const mesh = new T.Mesh(
    pageGeometry(quads, colors),
    new T.MeshBasicMaterial({ vertexColors: true, depthWrite: false }),
  );
  // A tall cached roof must never cover a real selectable face.
  mesh.renderOrder = -1;
  mesh.raycast = () => {};
  return mesh;
}
