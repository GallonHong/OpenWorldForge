// The presentation fixture intentionally contains no inventory bytes. Materialise
// its protected cells on a real Sponge document, leaving that fixture untouched.
import { Int8, TAG, TAG_TYPE } from 'nbtify';
import { createSchematic, encodeSchematic } from './archivox';
import { writeJavaNbt } from './archivox/exchange-common';
import type { SceneBlock } from './archivox/scene';
import { schematicInput } from './blueprints';
import { buildRiverbendInitialCells } from './district-scenarios/template';
import { defaultRoad, roadSection } from './road-profile';
export const RIVER_MIN = [-22, 59, -22] as const;
export const RIVER_MAX = [22, 77, 22] as const;
export const DISTRICT_MIN = [-56, 59, -22] as const;
export const DISTRICT_MAX = [39, 77, 47] as const;
export async function riverbendBytes(extended = false) {
  const origin = extended ? DISTRICT_MIN : RIVER_MIN;
  const end = extended ? DISTRICT_MAX : RIVER_MAX;
  const blocks = new Map<string, SceneBlock>();
  const put = (x: number, y: number, z: number, state: string, entity?: Uint8Array) => {
    blocks.set([x, y, z].join(','), {
      x: x - origin[0],
      y: y - origin[1],
      z: z - origin[2],
      state: 'minecraft:' + state,
      ...(entity ? { entity } : {}),
    });
  };
  const layers = roadSection(defaultRoad([0, 68, 0])).slices;
  for (let z = -22; z <= (extended ? 16 : 22); z++) {
    const slice = layers.find((s) => s.z === z);
    for (let x = -22; x <= 22; x++) {
      const channel = Math.abs(z) <= 8;
      const half = slice ? Math.floor(slice.total / 2) : 6;
      const road = Math.abs(x) <= half;
      const top = channel ? 59 : Math.max(64, 68 - Math.max(0, Math.abs(x) - half));
      for (let y = 59; y <= top; y++)
        put(
          x,
          y,
          z,
          y === 59 ? 'gravel' : y < top - 1 ? 'stone' : y < top ? 'dirt' : 'grass_block',
        );
      if (channel) put(x, 60, z, 'water[level=0]');
      if (road) put(x, 68, z, Math.abs(x) > half - 2 ? 'smooth_sandstone' : 'stone_bricks');
    }
  }
  for (const x of [-6, 6])
    for (let z = -8; z <= 8; z++) {
      put(x, 68, z, 'stone_bricks');
      put(x, 69, z, 'stone_brick_wall');
      if (Math.abs(z) === 6) {
        for (let y = 69; y <= 72; y++) put(x, y, z, 'chiseled_stone_bricks');
        put(x, 73, z, 'lantern[hanging=false]');
        for (let y = 60; y < 68; y++) put(x, y, z, 'stone_bricks');
      }
    }
  // Small brick storefront, entrance on the east. Preserve space at the chest.
  for (let x = -20; x <= -14; x++)
    for (let z = -16; z <= -9; z++) {
      put(x, 64, z, 'oak_planks');
      for (let y = 65; y <= 68; y++) {
        if (
          (x === -20 || x === -14 || z === -16 || z === -9) &&
          !(x === -14 && z === -12 && y <= 66)
        ) {
          const post = (x === -20 || x === -14) && (z === -16 || z === -9);
          put(x, y, z, post ? 'oak_log[axis=y]' : y === 66 ? 'glass' : 'bricks');
        }
      }
    }
  for (let y = 69; y <= 72; y++)
    for (let z = -17; z <= -8; z++)
      for (const x of [-21 + (y - 69), -13 - (y - 69)]) put(x, y, z, 'dark_oak_planks');
  for (let z = -17; z <= -8; z++) put(-17, 73, z, 'dark_oak_planks');
  for (const [x, z] of [
    [18, -18],
    [-14, 14],
    [17, 12],
    [11, -17],
  ] as const) {
    for (let y = 65; y <= 69; y++) put(x, y, z, 'oak_log[axis=y]');
    for (let y = 68; y <= 71; y++)
      for (let dx = -2; dx <= 2; dx++)
        for (let dz = -2; dz <= 2; dz++) {
          if (Math.abs(dx) + Math.abs(dz) <= 3 - (y - 69 > 0 ? y - 69 : 0) && (dx || dz || y > 69))
            put(x + dx, y, z + dz, 'oak_leaves[distance=1,persistent=true,waterlogged=false]');
        }
  }
  for (const c of buildRiverbendInitialCells()) {
    const [x, y, z] = c.coord;
    const entity =
      c.protectedKind === 'inventory'
        ? await writeJavaNbt(
            {
              Id: 'minecraft:chest',
              Pos: new Int32Array([x - origin[0], y - origin[1], z - origin[2]]),
              Data: {
                Items: Object.assign(
                  [{ Slot: new Int8(2), id: 'minecraft:diamond', Count: new Int8(8) }],
                  { [TAG_TYPE]: TAG.COMPOUND },
                ),
              },
            },
            true,
          )
        : undefined;
    const state =
      c.protectedKind === 'hand_edit_window'
        ? 'light_blue_stained_glass'
        : c.state.replace(/^minecraft:/, '');
    put(x, y, z, state, entity);
  }
  if (extended) {
    // Keep the original bridge, shop, inventory and trees; extend the
    // southern landing with a finite buildable bank and one hand-built tree.
    for (let z = origin[2] as number; z <= end[2]; z++)
      for (let x = origin[0] as number; x <= end[0]; x++) {
        if (z <= 16 && Math.abs(x) <= 22) continue;
        const water = Math.abs(z) <= 8;
        if (water) {
          put(x, 59, z, 'gravel');
          put(x, 60, z, 'water[level=0]');
          continue;
        }
        const top = z >= 17 ? 68 : 64;
        for (let y = 59; y <= top; y++)
          put(x, y, z, y === top ? 'grass_block' : y === top - 1 ? 'dirt' : 'stone');
      }
    for (let y = 69; y <= 74; y++) put(-52, y, 43, 'oak_log[axis=y]');
    for (let y = 72; y <= 76; y++)
      for (let dx = -2; dx <= 2; dx++)
        for (let dz = -2; dz <= 2; dz++) {
          if (Math.abs(dx) + Math.abs(dz) <= 3 - Math.max(0, y - 74) && (dx || dz || y > 74))
            put(-52 + dx, y, 43 + dz, 'oak_leaves[distance=1,persistent=true,waterlogged=false]');
        }
  }
  const doc = {
    ...createSchematic(
      {
        width: end[0] - origin[0] + 1,
        height: end[1] - origin[1] + 1,
        length: end[2] - origin[2] + 1,
      },
      3465,
    ),
    offset: origin,
  };
  return encodeSchematic(doc, [...blocks.values()]);
}
export async function riverbendInput() {
  return schematicInput('河湾镇.schem', await riverbendBytes());
}

export async function districtInput() {
  return schematicInput('河湾街区.schem', await riverbendBytes(true));
}
