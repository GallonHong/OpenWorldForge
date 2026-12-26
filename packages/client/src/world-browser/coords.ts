// Exact world <-> chunk <-> region coordinate math covering negative seams and 511/512 boundaries.
import type { WorldTileCoord } from './types';

export function chunkKey(cx: number, cz: number): string {
  return `${cx},${cz}`;
}

export function locateWorldCoord(worldX: number, worldZ: number): WorldTileCoord {
  const chunkX = Math.floor(worldX / 16);
  const chunkZ = Math.floor(worldZ / 16);
  const regionX = Math.floor(worldX / 512);
  const regionZ = Math.floor(worldZ / 512);
  return {
    worldX,
    worldZ,
    chunkX,
    chunkZ,
    regionX,
    regionZ,
    regionFile: `r.${regionX}.${regionZ}.mca`,
  };
}

export function chunkCenterToWorld(chunkX: number, chunkZ: number): readonly [number, number] {
  return [chunkX * 16 + 8, chunkZ * 16 + 8];
}
