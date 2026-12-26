import * as T from 'three';
import type { DrawQuad } from './shapes';

export type LodStats = {
  /** Loaded 16-cube pages. Both transparent and solid batches count as one page. */
  total: number;
  simplified: number;
  /** Main-pass voxel triangles before frustum culling, excluding grids and tools. */
  fullTriangles: number;
  visibleTriangles: number;
};

export type LodCamera = T.OrthographicCamera | T.PerspectiveCamera;

// Use the nearest depth, not distance to the orbit target. A close page at
// the side of the screen or behind the eye must not pop into a coarser level.
export function pageIsFar(camera: LodCamera, height: number, position: T.Vector3, far: boolean) {
  const m = camera.matrixWorldInverse.elements;
  let pixels = (height * camera.projectionMatrix.elements[5]) / 2;
  if (camera instanceof T.PerspectiveCamera) {
    const depth =
      -m[14] -
      m[2] * position.x -
      m[6] * position.y -
      m[10] * position.z -
      16 * (Math.max(0, m[2]) + Math.max(0, m[6]) + Math.max(0, m[10]));
    if (depth <= camera.near) return false;
    pixels /= depth;
  }
  return pixels > 0 && (far ? pixels < 4.5 : pixels <= 3.5);
}

// Only drop a direction when *every* face in this page points away from
// the eye. An eye between the two planes keeps both directions. Orthographic
// viewing rays are parallel, including when the view is panned off centre.
function facing(camera: LodCamera, position: T.Vector3) {
  const m = camera.matrixWorldInverse.elements;
  let mask = 0;
  for (let axis = 0; axis < 3; axis++) {
    if (camera instanceof T.PerspectiveCamera) {
      const eye = camera.position.getComponent(axis) - position.getComponent(axis);
      if (eye < 16) mask |= 1 << (axis * 2);
      if (eye > 0) mask |= 2 << (axis * 2);
    } else {
      const towardsEye = m[2 + 4 * axis]!;
      if (towardsEye < 0) mask |= 1 << (axis * 2);
      if (towardsEye > 0) mask |= 2 << (axis * 2);
    }
  }
  return mask;
}

type Surface = { geometry: T.BufferGeometry; quads: DrawQuad[] };

// Keep the original index order permanently available for raycasts and
// shadow maps. Only the main colour pass uses the camera-facing subset.
// One reusable suffix per buffer bounds memory, regardless of view changes.
function makeIndex({ geometry, quads }: Surface) {
  const original = geometry.getIndex()!;
  const count = original.count;
  const data = new Uint32Array(count * 2);
  data.set(original.array);
  const index = new T.BufferAttribute(data, 1).setUsage(T.DynamicDrawUsage);
  geometry.setIndex(index);
  geometry.setDrawRange(0, count);
  let previous = -1;
  let visible = count;
  return {
    count,
    select(mask: number) {
      if (mask === previous) return visible;
      previous = mask;
      visible = 0;
      for (let i = 0; i < quads.length; i++) {
        if (!(mask & (1 << quads[i]![3]))) continue;
        data.copyWithin(count + visible, 6 * i, 6 * i + 6);
        visible += 6;
      }
      if (visible && visible !== count) {
        index.clearUpdateRanges();
        index.addUpdateRange(count, visible);
        index.needsUpdate = true;
      }
      return visible;
    },
  };
}

export function pageLod(
  mesh: T.Mesh<T.BufferGeometry, T.Material>,
  quads: DrawQuad[],
  simplify: () => Surface | null,
) {
  const full = { geometry: mesh.geometry, quads };
  let proxy: Surface | null | undefined;
  const fullIndex = makeIndex(full);
  let proxyIndex: ReturnType<typeof makeIndex> | undefined;
  let far = false;
  let range: ReturnType<typeof makeIndex> | undefined;
  let length = quads.length * 6;
  mesh.onBeforeRender = () => {
    if (range && length !== range.count) mesh.geometry.setDrawRange(range.count, length);
  };
  mesh.onAfterRender = () => {
    if (range) mesh.geometry.setDrawRange(0, range.count);
  };
  return {
    update(camera: LodCamera, height: number, enabled: boolean, allowProxy: boolean) {
      far = enabled && pageIsFar(camera, height, mesh.position, far);
      if (!far) {
        mesh.geometry = full.geometry;
        range = undefined;
        return 0;
      }
      if (allowProxy && proxy === undefined) proxy = simplify();
      if (allowProxy && proxy) {
        mesh.geometry = proxy.geometry;
        range = proxyIndex ??= makeIndex(proxy);
      } else {
        mesh.geometry = full.geometry;
        range = fullIndex;
      }
      length = range.select(facing(camera, mesh.position));
      return 2 * quads.length - length / 3;
    },
    dispose() {
      proxy?.geometry.dispose();
    },
  };
}
