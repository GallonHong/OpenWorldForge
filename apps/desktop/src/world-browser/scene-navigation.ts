import type { BrowserView } from '../../../../packages/client/src/world-browser/desktop';
import type { CameraPose } from '@owf/viewport';
import type { XYZ } from '@owf/client';
import { locateWorldCoord } from '../../../../packages/client/src/world-browser';

type Pair = [number, number];

export function column(view: BrowserView, [x, z]: Pair) {
  const { chunkX, chunkZ } = locateWorldCoord(Math.floor(x), Math.floor(z));
  const tile = view.tiles.find((t) => t.chunkX === chunkX && t.chunkZ === chunkZ);
  if (!tile || tile.status !== 'loaded') return {};
  const index = Math.floor(x) - 16 * chunkX + 16 * (Math.floor(z) - 16 * chunkZ);
  const top = tile.top[index];
  return { top: top === -2147483648 ? undefined : top, openY: tile.openY?.[index] };
}

// Missing samples or a roof far overhead cannot by themselves trigger a layer
// change. The native open-air mask extends beneath bridges and into entrances.
export function followLayer(current: number | undefined, eye: number, openY?: number) {
  if (openY === undefined) return current;
  if (current === undefined) return eye < openY - 1 ? Math.floor(eye) + 8 : undefined;
  if (eye >= openY) return undefined;
  // Hysteresis in a 24-block slab, with overlap on ascent and descent.
  if (eye > current - 3 || eye < current - 16) return Math.floor(eye) + 8;
  return current;
}

export function focusPoint(pose: CameraPose, origin: XYZ, travel: boolean): XYZ {
  const local = travel && pose.view === 'perspective' ? pose.position : pose.target;
  return local.map((value, i) => value + origin[i]!) as XYZ;
}

export function advance(center: Pair, pose: CameraPose, step: 1 | -1): Pair {
  const dx = pose.target[0] - pose.position[0],
    dz = pose.target[2] - pose.position[2];
  const axis = Math.abs(dx) > Math.abs(dz) ? 0 : 1;
  const next: Pair = [...center];
  next[axis] += 16 * step * ((axis === 0 ? dx : dz) > 0 ? 1 : -1);
  return next;
}

export function movedPose(pose: CameraPose, delta: XYZ): CameraPose {
  const add = (p: XYZ) => p.map((v, i) => v + delta[i]!) as XYZ;
  return { ...pose, position: add(pose.position), target: add(pose.target) };
}

export function needsWindow([x, z]: Pair, [cx, cz]: Pair) {
  // Keep a margin on both sides of chunk seams. Small back-and-forth
  // movement at a seam must not repeatedly reload both windows.
  return (
    Math.max(
      Math.abs(x - (Math.floor(cx / 16) * 16 + 8)),
      Math.abs(z - (Math.floor(cz / 16) * 16 + 8)),
    ) >= 14
  );
}
