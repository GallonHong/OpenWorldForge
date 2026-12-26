import type { HorizonTile } from '@owf/viewport';
import { chunkKey } from '../../../../packages/client/src/world-browser/coords';
import {
  AIR,
  type Sheet,
  type SurfaceAtlas,
} from '../../../../packages/client/src/world-browser/surface-atlas';

const radius = 16;

// At most four region lookups. The atlas itself may span the whole world.
export function horizonSheets(atlas: SurfaceAtlas, [x, z]: readonly [number, number]) {
  const sheets: Sheet[] = [];
  for (
    let rz = Math.floor((z - radius * 16) / 512);
    rz <= Math.floor((z + radius * 16) / 512);
    rz++
  )
    for (
      let rx = Math.floor((x - radius * 16) / 512);
      rx <= Math.floor((x + radius * 16) / 512);
      rx++
    ) {
      const sheet = atlas.sheets.get(chunkKey(rx, rz));
      if (sheet) sheets.push(sheet);
    }
  return sheets;
}

export function horizonTiles(sheets: readonly Sheet[], center: readonly [number, number]) {
  const tiles: HorizonTile[] = [];
  const cx = Math.floor(center[0] / 16),
    cz = Math.floor(center[1] / 16);
  for (const { origin, tops, colors } of sheets) {
    const x0 = origin[0] / 16,
      z0 = origin[1] / 16;
    for (let z = Math.max(cz - radius, z0); z <= Math.min(cz + radius, z0 + 31); z++)
      for (let x = Math.max(cx - radius, x0); x <= Math.min(cx + radius, x0 + 31); x++) {
        if (Math.abs(cx - x) <= 1 && Math.abs(cz - z) <= 1) continue;
        const i = x - x0 + 32 * (z - z0),
          j = i * 4,
          y = tops[i]!;
        if (y === AIR || !colors[j + 3]) continue;
        const rgb = (colors[j]! << 16) | (colors[j + 1]! << 8) | colors[j + 2]!;
        tiles.push({ x: x * 16, y, z: z * 16, rgb });
      }
  }
  return tiles;
}
