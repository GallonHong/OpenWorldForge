import * as T from 'three';
import type { TerrainFeedback } from '@owf/client';
import type { TerrainStrokeEvent } from './index';

type Request = (e: TerrainStrokeEvent) => Promise<TerrainFeedback | null>;

// One native query at a time. Keep only the most recent pending pointer
// position. A late result cannot outlive its drag, document or active mode.
export function terrainQueue(request: Request, draw: (v: TerrainFeedback) => void) {
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest: (() => TerrainStrokeEvent) | undefined;
  let running = false;
  function schedule() {
    if (timer !== undefined || running || !latest) return;
    timer = setTimeout(async () => {
      timer = undefined;
      if (!latest) return;
      const current = generation;
      const sample = latest;
      latest = undefined;
      running = true;
      try {
        const result = await request(sample());
        if (current === generation && result) draw(result);
      } catch {
        // A pending edit or page change may invalidate this read. The final
        // stroke is validated independently by the authoritative editor.
      } finally {
        running = false;
        schedule();
      }
    }, 110);
  }
  return {
    push(sample: () => TerrainStrokeEvent) {
      latest = sample;
      schedule();
    },
    cancel() {
      generation++;
      latest = undefined;
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

export function terrainOverlay(scene: T.Scene) {
  // Allocate only in the main terrain viewport, when native feedback arrives.
  let boxes: T.InstancedMesh<T.BoxGeometry, T.MeshBasicMaterial> | undefined;
  const matrix = new T.Matrix4(),
    rise = new T.Color(0x40d6a2),
    cut = new T.Color(0xf3b16a);
  function draw(columns: TerrainFeedback['columns'], anchor: T.Vector3) {
    if (!boxes) {
      boxes = new T.InstancedMesh(
        new T.BoxGeometry(),
        new T.MeshBasicMaterial({
          depthTest: false,
          depthWrite: false,
          transparent: true,
          opacity: 0.52,
        }),
        4096,
      );
      boxes.frustumCulled = false;
      boxes.renderOrder = 5;
      scene.add(boxes);
    }
    let i = 0;
    for (const [x, z, oldY, newY] of columns) {
      if (oldY === newY || i === 4096) continue;
      matrix
        .makeScale(0.96, Math.abs(newY - oldY), 0.96)
        .setPosition(x + 0.5 - anchor.x, (oldY + newY) / 2 + 1 - anchor.y, z + 0.5 - anchor.z);
      boxes.setMatrixAt(i, matrix);
      boxes.setColorAt(i++, newY > oldY ? rise : cut);
    }
    boxes.count = i;
    boxes.visible = i > 0;
    boxes.instanceMatrix.needsUpdate = true;
    if (boxes.instanceColor) boxes.instanceColor.needsUpdate = true;
  }
  return {
    draw,
    hide() {
      if (boxes) boxes.visible = false;
    },
    dispose() {
      if (boxes) {
        scene.remove(boxes);
        boxes.dispose();
        boxes.geometry.dispose();
        boxes.material.dispose();
        boxes = undefined;
      }
    },
  };
}
