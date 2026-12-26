import type { SceneBlock } from '../archivox/scene';
import { createSchematic, encodeSchematic } from '../archivox';

export const warehouseName = '河湾仓库-5x4x5.schem';
export async function exampleWarehouse() {
  const blocks: SceneBlock[] = [];
  for (let y = 0; y < 4; y++)
    for (let z = 0; z < 5; z++)
      for (let x = 0; x < 5; x++) {
        const edge = x === 0 || x === 4 || z === 0 || z === 4;
        if (y > 0 && y < 3 && (!edge || (z === 0 && x === 2))) continue;
        const state =
          y === 0
            ? 'stone_bricks'
            : y === 3
              ? 'spruce_planks'
              : (x === 0 || x === 4) && z === 2 && y === 2
                ? 'glass'
                : 'oak_planks';
        blocks.push({ x, y, z, state: 'minecraft:' + state });
      }
  const bytes = await encodeSchematic(createSchematic({ width: 5, height: 4, length: 5 }), blocks);
  return new File([new Uint8Array(bytes)], warehouseName, { type: 'application/octet-stream' });
}
