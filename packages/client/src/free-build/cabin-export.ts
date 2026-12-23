// Real dual-platform cabin exporter & reader:
// - Java `.schem` via Archivox (`createSchematic`, `encodeSchematic`, `decodeSchematic`)
// - Bedrock `.mcstructure` via `nbtify` little-endian NBT (`format_version: 1`)
import { Int8, Int32, read, write, type CompoundTag } from 'nbtify';
import { createSchematic, decodeSchematic, encodeSchematic } from '../archivox';
import { FreeBuildSession } from './gesture';
import type { CabinVoxel, DualPlatformExportReport, Point3 } from './types';

export const CABIN_SIZE: Point3 = [5, 4, 5];

/** Small cabin with directional stairs, glass panes, and an explicit hollow air doorway at (2, 1..2, 0). */
export function buildCabinSample(): CabinVoxel[] {
  const [w, h, l] = CABIN_SIZE;
  const blocks: CabinVoxel[] = [];
  for (let x = 0; x < w; x++) {
    for (let z = 0; z < l; z++) {
      blocks.push({ x, y: 0, z, state: 'minecraft:oak_planks' });
      for (let y = 1; y < h - 1; y++) {
        const isWall = x === 0 || x === w - 1 || z === 0 || z === l - 1;
        if (!isWall) continue;
        // Explicit air doorway at front center z=0, x=2, y=1..2 (clears existing destination blocks).
        if (z === 0 && x === 2) {
          blocks.push({ x, y, z, state: 'minecraft:air' });
          continue;
        }
        // Glass windows on side walls y=2
        if ((x === 0 || x === w - 1) && z === 2 && y === 2) {
          blocks.push({ x, y, z, state: 'minecraft:glass_pane' });
          continue;
        }
        blocks.push({ x, y, z, state: 'minecraft:stone_bricks' });
      }
    }
  }
  // Roof row of directional stairs at y=3, z=0..4 along x=0 facing east, x=4 facing west.
  for (let z = 0; z < l; z++) {
    blocks.push({
      x: 0,
      y: 3,
      z,
      state: 'minecraft:oak_stairs[facing=east,half=bottom,shape=straight,waterlogged=false]',
    });
    blocks.push({
      x: w - 1,
      y: 3,
      z,
      state: 'minecraft:oak_stairs[facing=west,half=bottom,shape=straight,waterlogged=false]',
    });
  }
  return blocks;
}

const JAVA_FACING_TO_BEDROCK: Record<string, number> = {
  east: 0,
  west: 1,
  south: 2,
  north: 3,
};
const BEDROCK_DIR_TO_JAVA: Record<number, string> = {
  0: 'east',
  1: 'west',
  2: 'south',
  3: 'north',
};

const BEDROCK_SNAPSHOT_VERSION = 18087969;

function toBedrockPaletteEntry(state: string): CompoundTag {
  const baseName = state.split('[')[0]!;
  if (baseName === 'minecraft:air') {
    return {
      name: 'minecraft:air',
      states: {},
      version: new Int32(BEDROCK_SNAPSHOT_VERSION),
    };
  }
  if (baseName === 'minecraft:oak_planks') {
    return {
      name: 'minecraft:planks',
      states: { wood_type: 'oak' },
      version: new Int32(BEDROCK_SNAPSHOT_VERSION),
    };
  }
  if (baseName === 'minecraft:stone_bricks') {
    return {
      name: 'minecraft:stonebrick',
      states: { stone_brick_type: 'default' },
      version: new Int32(BEDROCK_SNAPSHOT_VERSION),
    };
  }
  if (baseName === 'minecraft:glass_pane') {
    return {
      name: 'minecraft:glass_pane',
      states: {},
      version: new Int32(BEDROCK_SNAPSHOT_VERSION),
    };
  }
  if (baseName === 'minecraft:oak_stairs') {
    const facing = /facing=([a-z]+)/.exec(state)?.[1] ?? 'north';
    const half = /half=([a-z]+)/.exec(state)?.[1] ?? 'bottom';
    return {
      name: 'minecraft:oak_stairs',
      states: {
        weirdo_direction: new Int32(JAVA_FACING_TO_BEDROCK[facing] ?? 0),
        // Match bridge_data.json v18087969 boolean encoding (NBT Byte / Int8, never Int32).
        upside_down_bit: new Int8(half === 'top' ? 1 : 0),
      },
      version: new Int32(BEDROCK_SNAPSHOT_VERSION),
    };
  }
  return {
    name: baseName,
    states: {},
    version: new Int32(BEDROCK_SNAPSHOT_VERSION),
  };
}

function fromBedrockPaletteEntry(entry: CompoundTag): string {
  const name = String(entry.name ?? 'minecraft:air');
  const states = (entry.states ?? {}) as Record<string, unknown>;
  if (name === 'minecraft:air') return 'minecraft:air';
  if (name === 'minecraft:planks' && String(states.wood_type ?? 'oak') === 'oak') {
    return 'minecraft:oak_planks';
  }
  if (
    name === 'minecraft:stonebrick' &&
    String(states.stone_brick_type ?? 'default') === 'default'
  ) {
    return 'minecraft:stone_bricks';
  }
  if (name === 'minecraft:glass_pane') return 'minecraft:glass_pane';
  if (name === 'minecraft:oak_stairs') {
    const rawDir = Number(
      typeof states.weirdo_direction === 'object' && states.weirdo_direction
        ? states.weirdo_direction.valueOf()
        : (states.weirdo_direction ?? 0),
    );
    const rawHalf = Number(
      typeof states.upside_down_bit === 'object' && states.upside_down_bit
        ? states.upside_down_bit.valueOf()
        : (states.upside_down_bit ?? 0),
    );
    const facing = BEDROCK_DIR_TO_JAVA[rawDir] ?? 'north';
    const half = rawHalf ? 'top' : 'bottom';
    return `minecraft:oak_stairs[facing=${facing},half=${half},shape=straight,waterlogged=false]`;
  }
  return name;
}

export async function encodeCabinMcstructure(
  size: Point3,
  voxels: readonly CabinVoxel[],
): Promise<Uint8Array> {
  const [w, h, l] = size;
  const total = w * h * l;
  // -1 represents structure void (preserve existing destination block).
  // Explicit `minecraft:air` entries are written into `block_palette` with non-negative indices.
  const layer0 = new Int32Array(total).fill(-1);
  const layer1 = new Int32Array(total).fill(-1);
  const paletteIndex = new Map<string, number>();
  const blockPalette: CompoundTag[] = [];

  for (const v of voxels) {
    let idx = paletteIndex.get(v.state);
    if (idx === undefined) {
      idx = blockPalette.length;
      paletteIndex.set(v.state, idx);
      blockPalette.push(toBedrockPaletteEntry(v.state));
    }
    const flat = v.x * (h * l) + v.y * l + v.z;
    layer0[flat] = idx;
  }

  const root: CompoundTag = {
    format_version: new Int32(1),
    size: [new Int32(w), new Int32(h), new Int32(l)],
    structure_world_origin: [new Int32(0), new Int32(0), new Int32(0)],
    structure: {
      block_indices: [
        Array.from(layer0, (v) => new Int32(v)),
        Array.from(layer1, (v) => new Int32(v)),
      ],
      entities: [],
      palette: {
        default: {
          block_palette: blockPalette,
          block_position_data: {},
        },
      },
    },
  };
  return write(root, { endian: 'little', compression: null, bedrockLevel: false });
}

export async function decodeCabinMcstructure(bytes: Uint8Array): Promise<{
  size: Point3;
  voxels: CabinVoxel[];
  weirdoDirection: number | null;
}> {
  const parsed = await read(bytes, { endian: 'little', compression: null, bedrockLevel: false });
  const root = (parsed.data ?? parsed) as unknown as Record<string, unknown>;
  const rawSize = root.size as unknown[];
  const w = Number(rawSize[0]?.valueOf());
  const h = Number(rawSize[1]?.valueOf());
  const l = Number(rawSize[2]?.valueOf());
  const structure = root.structure as Record<string, unknown>;
  const indices = (structure.block_indices as unknown[][])[0]!;
  const paletteRoot = (structure.palette as Record<string, unknown>).default as Record<
    string,
    unknown
  >;
  const blockPalette = paletteRoot.block_palette as CompoundTag[];

  let weirdoDirection: number | null = null;
  for (const entry of blockPalette) {
    if (entry.name === 'minecraft:oak_stairs') {
      const states = (entry.states ?? {}) as Record<string, unknown>;
      weirdoDirection = Number(states.weirdo_direction?.valueOf());
      break;
    }
  }

  const voxels: CabinVoxel[] = [];
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      for (let z = 0; z < l; z++) {
        const flat = x * (h * l) + y * l + z;
        const pIdx = Number(indices[flat]?.valueOf());
        if (pIdx < 0) continue;
        const state = fromBedrockPaletteEntry(blockPalette[pIdx]!);
        voxels.push({ x, y, z, state });
      }
    }
  }
  return { size: [w, h, l], voxels, weirdoDirection };
}

export async function verifyDualPlatformCabinExport(): Promise<DualPlatformExportReport> {
  const cabin = buildCabinSample();

  // 1. Java .schem export & readback via Archivox
  const doc = createSchematic(
    { width: CABIN_SIZE[0], height: CABIN_SIZE[1], length: CABIN_SIZE[2] },
    3465,
  );
  const schemBytes = await encodeSchematic(doc, cabin);
  const schemDecoded = await decodeSchematic(schemBytes);
  const schemStairs = schemDecoded.blocks.filter((b) =>
    b.state.startsWith('minecraft:oak_stairs['),
  );
  const schemGlass = schemDecoded.blocks.filter((b) => b.state.startsWith('minecraft:glass_pane'));
  const schemDoorSolid = schemDecoded.blocks.some(
    (b) => b.x === 2 && b.z === 0 && (b.y === 1 || b.y === 2) && b.state !== 'minecraft:air',
  );

  // 2. Bedrock .mcstructure export & readback via nbtify little-endian NBT
  const mcBytes = await encodeCabinMcstructure(CABIN_SIZE, cabin);
  const mcDecoded = await decodeCabinMcstructure(mcBytes);
  const mcStairs = mcDecoded.voxels.filter((b) => b.state.startsWith('minecraft:oak_stairs['));
  const mcGlass = mcDecoded.voxels.filter((b) => b.state.startsWith('minecraft:glass_pane'));
  const mcDoorAir =
    mcDecoded.voxels.some(
      (b) => b.x === 2 && b.y === 1 && b.z === 0 && b.state === 'minecraft:air',
    ) &&
    mcDecoded.voxels.some(
      (b) => b.x === 2 && b.y === 2 && b.z === 0 && b.state === 'minecraft:air',
    );
  const mcDoorSolid = mcDecoded.voxels.some(
    (b) => b.x === 2 && b.z === 0 && (b.y === 1 || b.y === 2) && b.state !== 'minecraft:air',
  );

  // 3. Re-place decoded cabin into a second independent project session.
  const secondProject = new FreeBuildSession();
  const secondProjectPlacedCount = secondProject.placeImportedBlocks(
    [10, 64, 10],
    mcDecoded.voxels,
  );

  const ok =
    schemStairs.length === 10 &&
    schemGlass.length === 2 &&
    !schemDoorSolid &&
    mcStairs.length === 10 &&
    mcGlass.length === 2 &&
    mcDoorAir &&
    !mcDoorSolid &&
    mcDecoded.weirdoDirection === 0 &&
    secondProjectPlacedCount === cabin.length;

  return {
    ok,
    size: CABIN_SIZE,
    schemBytes: schemBytes.byteLength,
    mcstructureBytes: mcBytes.byteLength,
    schemReadback: {
      ok: schemStairs.length === 10 && schemGlass.length === 2 && !schemDoorSolid,
      stairsCount: schemStairs.length,
      glassCount: schemGlass.length,
      doorwayIsAir: !schemDoorSolid,
    },
    mcstructureReadback: {
      ok: mcStairs.length === 10 && mcGlass.length === 2 && mcDoorAir && !mcDoorSolid,
      stairsCount: mcStairs.length,
      glassCount: mcGlass.length,
      doorwayIsAir: mcDoorAir && !mcDoorSolid,
      weirdoDirection: mcDecoded.weirdoDirection,
    },
    secondProjectPlacedCount,
    checklist: [
      {
        item: '导出格式',
        java: 'Sponge .schem (Archivox)',
        bedrock: 'Bedrock .mcstructure (LE NBT)',
      },
      {
        item: '带朝向楼梯',
        java: `${schemStairs.length} 格`,
        bedrock: `${mcStairs.length} 格 (dir=${mcDecoded.weirdoDirection})`,
      },
      { item: '玻璃窗', java: `${schemGlass.length} 格`, bedrock: `${mcGlass.length} 格` },
      {
        item: '中空门洞',
        java: !schemDoorSolid ? '保留空气' : '异常填充',
        bedrock: !mcDoorSolid ? '保留空气' : '异常填充',
      },
    ],
  };
}
