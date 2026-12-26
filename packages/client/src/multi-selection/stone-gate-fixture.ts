// Deterministic stone-gate voxel fixture matching `crates/session/src/voxels.rs::demo()`.
import type { Point3 } from './types';

export function coordKey(p: Point3): string {
  return `${p[0]},${p[1]},${p[2]}`;
}

export function parseCoordKey(key: string): Point3 {
  const [x, y, z] = key.split(',').map(Number);
  return [x!, y!, z!];
}

export function createStoneGateVoxels(): Map<string, string> {
  const map = new Map<string, string>();
  for (let x = -6; x <= 6; x++) {
    for (let z = -4; z <= 4; z++) {
      map.set(coordKey([x, 62, z]), 'minecraft:dirt');
      map.set(
        coordKey([x, 63, z]),
        x >= -1 && x <= 1 ? 'minecraft:stone_bricks' : 'minecraft:grass_block',
      );
    }
  }
  for (const x of [-3, 3]) {
    for (let y = 64; y <= 69; y++) {
      map.set(
        coordKey([x, y, 0]),
        y === 64 || y === 69 ? 'minecraft:stone_bricks' : 'minecraft:oak_log[axis=y]',
      );
    }
  }
  for (let x = -4; x <= 4; x++) {
    map.set(coordKey([x, 70, 0]), x === 0 ? 'minecraft:gold_block' : 'minecraft:stone_bricks');
  }
  for (let x = -2; x <= 2; x++) {
    map.set(coordKey([x, 71, 0]), 'minecraft:stone_bricks');
  }
  return map;
}

export const STONE_GATE_S01_EXPECTED = Object.freeze({
  initialBox: { min: [-4, 70, 0] as Point3, max: [2, 71, 0] as Point3, nonAirOnly: true },
  initialCount: 12,
  appendBox: { min: [3, 70, 0] as Point3, max: [4, 70, 0] as Point3, nonAirOnly: true },
  afterAppendCount: 14,
  subtractGold: { min: [0, 70, 0] as Point3, max: [0, 70, 0] as Point3, nonAirOnly: false },
  afterSubtractCount: 13,
  goldCoord: [0, 70, 0] as Point3,
  selectedProtectedCoord: [1, 70, 0] as Point3,
});
