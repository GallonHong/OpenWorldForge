import { type Snapshot, pos, volume } from './index';
import type { XYZ } from '../voxels';

export type Sample = 'shops' | 'hall' | 'desk' | 'shell';
/** Synthetic controls. Never pass the variant, expected count or seed points to analysis. */
export function recognitionSample(variant: Sample): Snapshot {
  const desk = variant === 'desk';
  const size: XYZ = desk ? [13, 9, 11] : [33, 9, 11];
  const min: XYZ = [-17, 64, -4];
  const palette = [
    'air',
    'oak_planks',
    'stone_bricks',
    'glass',
    'potted_fern',
    'bookshelf',
    'bricks',
  ].map((id) => ({ id: 'minecraft:' + id }));
  const cells: Snapshot['cells'] = [];
  function material(x: number, y: number, z: number) {
    if (desk) {
      if (!y || (z === 1 && y < 8)) return 1;
      if (y === 3 && x >= 3 && x <= 7 && z >= 2 && z <= 4) return 1;
      if (y < 3 && (x === 3 || x === 7) && (z === 2 || z === 4)) return 1;
      if (y === 4 && x === 4 && z === 3) return 4;
      if ((x === 5 && z === 6 && y <= 2) || (x === 5 && z === 7 && y <= 3)) return 1;
      if (x === 10 && z === 2 && y <= 5) return 5;
      return 0;
    }
    if (x < 1 || x > 31 || y < 1 || y > 6 || z < 1 || z > 9) return 0;
    if (y === 1 || y === 6) return 2;
    if (x === 1 || x === 31 || z === 9) return 2;
    if (z === 1) {
      if (x % 5 === 3 && y < 4) return 0;
      if ((x % 5 === 2 || x % 5 === 4) && y === 3) return 3;
      return 2;
    }
    return variant === 'shops' && x % 5 === 1 ? 2 : 0;
  }
  const holes: number[] = [];
  for (let i = 0; i < volume(size); i++) {
    const [x, y, z] = pos(i, size, [0, 0, 0]);
    if (variant === 'shell' && x > 1 && x < 31 && z > 1 && z < 9 && y > 1 && y < 6) holes.push(i);
    else cells.push([i, material(x, y, z)]);
  }
  const displayName = { shops: '连排商街', hall: '通厅对照', shell: '街屋外壳', desk: '靠墙书桌' }[
    variant
  ];
  return {
    min,
    size,
    cells,
    holes,
    palette,
    source: {
      sourceId: 'demo-' + variant,
      displayName,
      platform: 'java',
      dimension: 'overworld',
      version: '3465',
      readOnly: true,
    },
    dataVersion: 3465,
    fingerprint: 'demo-34-v1-' + variant,
  };
}
