import * as T from 'three';
import { pageGeometry } from './voxels';
import type { DrawQuad } from './shapes';
import type { VoxelPreview, XYZ } from '@owf/client';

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

type Handoff = {
  source: string;
  dimension: string;
  revision: number;
  center: readonly [number, number];
};
// Four positions and linear RGB values (3 floats each), six Uint32 indices.
export const horizonBytesPerFace = 4 * 3 * 4 * 2 + 6 * 4;
export function horizonWindow(world: VoxelPreview | null): Handoff | undefined {
  const edit = world?.edit,
    project = edit?.worldProject;
  if (!edit || !project || edit.pending) return;
  const { source, center } = project;
  return {
    source: source.sourceId,
    dimension: 'dimension' in project ? String(project.dimension) : 'overworld',
    revision: edit.revision,
    center,
  };
}
/** Only carry nearby, same-revision profiles. The caller rebuilds positions
 * against the incoming anchor; no mesh-local offsets survive this transition. */
export function handoffHorizon(
  before: Handoff | undefined,
  after: Handoff | undefined,
  collect: ((cx: number, cz: number) => readonly HorizonTile[]) | undefined,
) {
  if (
    !before ||
    !after ||
    !collect ||
    before.source !== after.source ||
    before.dimension !== after.dimension ||
    before.revision !== after.revision
  )
    return [];
  const [cx, cz] = after.center;
  if (Math.max(Math.abs(cx - before.center[0]), Math.abs(cz - before.center[1])) > 2) return [];
  return collect(cx, cz).filter(
    (t) =>
      t.faces &&
      (Math.abs(Math.floor(t.x / 16) - cx) > 1 || Math.abs(Math.floor(t.z / 16) - cz) > 1),
  );
}

export function horizonMesh(
  tiles: readonly HorizonTile[],
  origin: T.Vector3,
  solidMaterial?: T.MeshBasicMaterial,
) {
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
  const geometry = pageGeometry(quads, colors);
  // This shader needs no texture atlas, normals or editable surface ids.
  // Mesh.raycast computes its face normal from vertex positions.
  if (solid) for (const key of ['normal', 'surface', 'uv']) geometry.deleteAttribute(key);
  const mesh = new T.Mesh(
    geometry,
    solid && solidMaterial
      ? solidMaterial
      : new T.MeshBasicMaterial({ vertexColors: true, depthWrite: solid }),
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
