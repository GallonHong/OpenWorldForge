import * as T from 'three';
import type { XYZ, Selection } from '@owf/client';
import {
  createWorkplaneMeta,
  pickPlacementTarget,
  MAX_PROJECT_AXIS,
  MAX_PROJECT_VOLUME,
  I32_MIN,
  I32_MAX,
} from '../../client/src/project-templates';

export type Workplane = Selection & { planeY: number };

const empty: ReadonlyMap<string, string> = new Map();
function coordinate(value: number) {
  return Number.isInteger(value) && value >= I32_MIN && value <= I32_MAX;
}

export function validWorkplane({ min, max, planeY }: Workplane) {
  const dimensions = max.map((v, i) => v - min[i]! + 1);
  return (
    min.length === 3 &&
    max.length === 3 &&
    min.every(coordinate) &&
    max.every(coordinate) &&
    coordinate(planeY) &&
    dimensions.every((n) => n > 0 && n <= MAX_PROJECT_AXIS) &&
    dimensions.reduce((a, b) => a * b, 1) <= MAX_PROJECT_VOLUME &&
    planeY >= min[1] &&
    planeY <= max[1]
  );
}

// Vertices stay near zero even for a project on the last signed 32-bit column.
// This helper stays outside the voxel batches, including raycast and export data.
export function createWorkplane(spec: Workplane, anchor: T.Vector3) {
  if (!validWorkplane(spec)) return;
  const { minX, maxX, minZ, maxZ, planeY } = createWorkplaneMeta(spec, spec.planeY);
  const width = maxX - minX + 1,
    depth = maxZ - minZ + 1;
  const offset = new T.Vector3(minX, planeY, minZ).sub(anchor);
  const vertices: number[] = [],
    colors: number[] = [];
  const boundary = new T.Color(0x8cc9e9),
    major = new T.Color(0x638bad),
    minor = new T.Color(0x486179);
  const xAxis = new T.Color(0xe48273),
    zAxis = new T.Color(0x71addd);
  function line(value: number, length: number, world: number, axis: T.Color) {
    const color =
      world === 0
        ? axis
        : value === 0 || value === length
          ? boundary
          : world % 8 === 0
            ? major
            : minor;
    colors.push(...color.toArray(), ...color.toArray());
  }
  for (let x = 0; x <= width; x++) {
    vertices.push(x, 0, 0, x, 0, depth);
    line(x, width, minX + x, zAxis);
  }
  for (let z = 0; z <= depth; z++) {
    vertices.push(0, 0, z, width, 0, z);
    line(z, depth, minZ + z, xAxis);
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  const grid = new T.LineSegments(
    geometry,
    new T.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    }),
  );
  grid.position.copy(offset);
  // Lift the visual only, leaving the mathematical target at planeY.
  grid.position.y += 0.006;
  const box = new T.Box3(offset.clone(), offset.clone().add(new T.Vector3(width, 1, depth)));
  const local: Selection = { min: [0, 0, 0], max: [width - 1, 0, depth - 1] };
  return {
    box,
    grid,
    pick(ray: T.Ray): XYZ | null {
      const origin = ray.origin.clone().sub(offset).toArray();
      const direction = ray.direction.toArray();
      if (!origin.every(Number.isFinite) || !direction.every(Number.isFinite)) return null;
      // Existing surfaces have already been tested by the scene's spatially batched mesh raycast.
      const result = pickPlacementTarget({ origin, direction }, local, 0, empty);
      if (!result.ok || !result.hit) return null;
      return [result.hit[0] + minX, planeY, result.hit[2] + minZ];
    },
    dispose() {
      geometry.dispose();
      grid.material.dispose();
    },
  };
}
