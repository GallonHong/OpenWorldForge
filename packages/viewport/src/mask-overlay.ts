import * as T from 'three';
import { maskPoint, type MaskSummary, type XYZ } from '@owf/client';

// Collapse adjacent local X slots into runs. Never draw the empty space between pages.
export function maskOverlay(scene: T.Scene) {
  const stroke = new T.LineBasicMaterial({ color: 0x44c7ff, depthTest: false, depthWrite: false });
  const soft = new T.MeshBasicMaterial({
    color: 0x27abff,
    opacity: 0.13,
    transparent: true,
    depthWrite: false,
  });
  const unit = new T.BoxGeometry();
  const edges = new T.EdgesGeometry(unit);
  const corners = edges.getAttribute('position');
  const group = new T.Group();
  scene.add(group);
  let lines: T.LineSegments | undefined, boxes: T.InstancedMesh | undefined;
  function clear() {
    group.clear();
    lines?.geometry.dispose();
    boxes?.dispose();
    boxes = undefined;
    lines = undefined;
  }
  function draw(summary: MaskSummary | null, rangeBox?: (a: XYZ, b: XYZ) => T.Box3) {
    clear();
    if (!rangeBox || !summary?.totalCells) return;
    const runs: T.Box3[] = [];
    for (const { page, slots } of summary.pageMasks) {
      for (let i = 0; i < slots.length; i++) {
        const at = maskPoint(page, slots[i]!);
        while ((slots[i]! & 15) < 15 && slots[i + 1] === slots[i]! + 1) i++;
        runs.push(rangeBox(at, maskPoint(page, slots[i]!)).expandByScalar(0.016));
      }
    }
    const points = new Float32Array(3 * corners.count * runs.length);
    const size = new T.Vector3(),
      center = new T.Vector3(),
      point = new T.Vector3(),
      matrix = new T.Matrix4();
    boxes = new T.InstancedMesh(unit, soft, runs.length);
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i]!;
      run.getCenter(center);
      run.getSize(size);
      boxes.setMatrixAt(i, matrix.makeScale(size.x, size.y, size.z).setPosition(center));
      for (let j = 0; j < corners.count; j++)
        point
          .fromBufferAttribute(corners, j)
          .multiply(size)
          .add(center)
          .toArray(points, (i * corners.count + j) * 3);
    }
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.BufferAttribute(points, 3));
    lines = new T.LineSegments(geometry, stroke);
    lines.renderOrder = 3;
    group.add(lines, boxes);
  }
  return {
    draw,
    dispose() {
      clear();
      scene.remove(group);
      unit.dispose();
      edges.dispose();
      stroke.dispose();
      soft.dispose();
    },
  };
}
