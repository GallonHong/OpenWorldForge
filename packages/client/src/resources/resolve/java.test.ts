import { describe, expect, it } from 'vitest';
import type { FaceIndex, PackSource, StateKey } from '../types';
import { createResolver } from '../resolver';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

function makeJavaPack(key: string, files: Record<string, string | Uint8Array>): PackSource {
  const encoder = new TextEncoder();
  const data = new Map<string, Uint8Array>();
  for (const [path, value] of Object.entries(files)) {
    data.set(path, typeof value === 'string' ? encoder.encode(value) : value);
  }
  return {
    key,
    name: key,
    edition: 'java',
    paths: new Set(data.keys()),
    async read(path: string): Promise<Uint8Array | undefined> {
      return data.get(path);
    },
  };
}

async function resolveAllFaces(
  resolver: ReturnType<typeof createResolver>,
  state: StateKey,
): Promise<Awaited<ReturnType<typeof resolver.resolve>>[]> {
  return Promise.all(
    ([0, 1, 2, 3, 4, 5] as FaceIndex[]).map((face) => resolver.resolve(state, face)),
  );
}

describe('Java blockstate and model resolver', () => {
  it('resolves horizontal oak_log with end caps rotated to Z and X axes', async () => {
    const base = makeJavaPack('base-java', {
      'assets/minecraft/blockstates/oak_log.json': JSON.stringify({
        variants: {
          'axis=y': { model: 'minecraft:block/oak_log' },
          'axis=z': { model: 'minecraft:block/oak_log_horizontal', x: 90 },
          'axis=x': { model: 'minecraft:block/oak_log_horizontal', x: 90, y: 90 },
        },
      }),
      'assets/minecraft/models/block/oak_log.json': JSON.stringify({
        parent: 'minecraft:block/cube_column',
        textures: {
          end: 'minecraft:block/oak_log_top',
          side: 'minecraft:block/oak_log',
        },
      }),
      'assets/minecraft/models/block/oak_log_horizontal.json': JSON.stringify({
        parent: 'minecraft:block/cube_column_horizontal',
        textures: {
          end: 'minecraft:block/oak_log_top',
          side: 'minecraft:block/oak_log',
        },
      }),
      'assets/minecraft/textures/block/oak_log.png': PNG,
      'assets/minecraft/textures/block/oak_log_top.png': PNG,
    });

    const resolver = createResolver([base]);

    const yFaces = await resolveAllFaces(resolver, {
      id: 'minecraft:oak_log',
      properties: { axis: 'y' },
    });
    expect(yFaces[2]?.path).toBe('assets/minecraft/textures/block/oak_log_top.png');
    expect(yFaces[3]?.path).toBe('assets/minecraft/textures/block/oak_log_top.png');
    expect(yFaces[0]?.path).toBe('assets/minecraft/textures/block/oak_log.png');
    expect(yFaces[0]?.turns).toBe(0);

    const zFaces = await resolveAllFaces(resolver, {
      id: 'minecraft:oak_log',
      properties: { axis: 'z' },
    });
    expect(zFaces[4]?.path).toBe('assets/minecraft/textures/block/oak_log_top.png'); // north
    expect(zFaces[5]?.path).toBe('assets/minecraft/textures/block/oak_log_top.png'); // south
    expect(zFaces[0]?.path).toBe('assets/minecraft/textures/block/oak_log.png'); // west
    expect(zFaces[0]?.turns).toBe(1);
    expect(zFaces[1]?.turns).toBe(3);

    const xFaces = await resolveAllFaces(resolver, {
      id: 'minecraft:oak_log',
      properties: { axis: 'x' },
    });
    expect(xFaces[0]?.path).toBe('assets/minecraft/textures/block/oak_log_top.png'); // west
    expect(xFaces[1]?.path).toBe('assets/minecraft/textures/block/oak_log_top.png'); // east
    expect(xFaces[4]?.path).toBe('assets/minecraft/textures/block/oak_log.png'); // north
    expect(xFaces[5]?.path).toBe('assets/minecraft/textures/block/oak_log.png'); // south
  });

  it('resolves grass_block tint, furnace boolean/facing variants, and custom namespace override', async () => {
    const low = makeJavaPack('low', {
      'assets/minecraft/blockstates/grass_block.json': JSON.stringify({
        variants: { '': { model: 'minecraft:block/grass_block' } },
      }),
      'assets/minecraft/models/block/grass_block.json': JSON.stringify({
        elements: [
          {
            from: [0, 0, 0],
            to: [16, 16, 16],
            faces: {
              down: { texture: '#bottom' },
              up: { texture: '#top', tintindex: 0 },
              north: { texture: '#side' },
              south: { texture: '#side' },
              west: { texture: '#side' },
              east: { texture: '#side' },
            },
          },
        ],
        textures: {
          bottom: 'block/dirt',
          top: 'block/grass_block_top',
          side: 'block/grass_block_side',
        },
      }),
      'assets/minecraft/blockstates/furnace.json': JSON.stringify({
        variants: {
          'facing=east,lit=true': { model: 'minecraft:block/furnace_on', y: 90 },
          'facing=north,lit=false': { model: 'minecraft:block/furnace' },
        },
      }),
      'assets/minecraft/models/block/furnace.json': JSON.stringify({
        parent: 'minecraft:block/orientable',
        textures: {
          top: 'block/furnace_top',
          front: 'block/furnace_front',
          side: 'block/furnace_side',
        },
      }),
      'assets/minecraft/models/block/furnace_on.json': JSON.stringify({
        parent: 'block/furnace',
        textures: {
          front: 'block/furnace_front_on',
        },
      }),
      'assets/owf/blockstates/slate.json': JSON.stringify({
        variants: { '': { model: 'owf:block/slate' } },
      }),
      'assets/owf/models/block/slate.json': JSON.stringify({
        parent: 'minecraft:block/cube_all',
        textures: { all: 'owf:block/slate' },
      }),
      'assets/minecraft/textures/block/dirt.png': PNG,
      'assets/minecraft/textures/block/grass_block_top.png': PNG,
      'assets/minecraft/textures/block/grass_block_side.png': PNG,
      'assets/minecraft/textures/block/furnace_top.png': PNG,
      'assets/minecraft/textures/block/furnace_front.png': PNG,
      'assets/minecraft/textures/block/furnace_front_on.png': PNG,
      'assets/minecraft/textures/block/furnace_side.png': PNG,
      'assets/owf/textures/block/slate.png': PNG,
    });

    const highPngOnly = makeJavaPack('high-tex', {
      'assets/owf/textures/block/slate.png': PNG,
    });

    const resolver = createResolver([highPngOnly, low]);

    const grassFaces = await resolveAllFaces(resolver, {
      id: 'minecraft:grass_block',
      properties: {},
    });
    expect(grassFaces[2]?.path).toBe('assets/minecraft/textures/block/dirt.png');
    expect(grassFaces[2]?.tint).toBeUndefined();
    expect(grassFaces[3]).toEqual({
      pack: 'low',
      path: 'assets/minecraft/textures/block/grass_block_top.png',
      turns: 0,
      tint: 'grass',
    });

    const furnaceOn = await resolveAllFaces(resolver, {
      id: 'minecraft:furnace',
      properties: { facing: 'east', lit: true },
    });
    expect(furnaceOn[1]?.path).toBe('assets/minecraft/textures/block/furnace_front_on.png');
    expect(furnaceOn[4]?.path).toBe('assets/minecraft/textures/block/furnace_side.png');

    const slate = await resolver.resolve({ id: 'owf:slate', properties: {} }, 3);
    expect(slate).toEqual({
      pack: 'high-tex',
      path: 'assets/owf/textures/block/slate.png',
      turns: 0,
    });
  });

  it('handles multipart AND/OR, numeric values, uvlock, weighted variants, cycles, and non-full-cube fallback', async () => {
    const pack = makeJavaPack('java-edge', {
      'assets/minecraft/blockstates/panel.json': JSON.stringify({
        multipart: [
          {
            when: {
              AND: [{ level: '2|3' }, { OR: [{ active: 'true' }, { mode: 'alt' }] }],
            },
            apply: { model: 'minecraft:block/panel_on', y: 90, uvlock: true },
          },
        ],
      }),
      'assets/minecraft/models/block/panel_on.json': JSON.stringify({
        elements: [
          {
            from: [0, 0, 0],
            to: [16, 16, 16],
            faces: {
              up: { texture: '#t', rotation: 90 },
            },
          },
        ],
        textures: { t: '#alias', alias: 'minecraft:block/panel_on' },
      }),
      'assets/minecraft/blockstates/weighted.json': JSON.stringify({
        variants: {
          '': [
            { model: 'minecraft:block/w_low', weight: 1 },
            { model: 'minecraft:block/w_high', weight: 5 },
          ],
        },
      }),
      'assets/minecraft/models/block/w_low.json': JSON.stringify({
        parent: 'minecraft:block/cube_all',
        textures: { all: 'block/w_low' },
      }),
      'assets/minecraft/models/block/w_high.json': JSON.stringify({
        parent: 'minecraft:block/cube_all',
        textures: { all: 'block/w_high' },
      }),
      'assets/minecraft/blockstates/parent_cycle.json': JSON.stringify({
        variants: { '': { model: 'minecraft:block/loop_a' } },
      }),
      'assets/minecraft/models/block/loop_a.json': JSON.stringify({
        parent: 'minecraft:block/loop_b',
      }),
      'assets/minecraft/models/block/loop_b.json': JSON.stringify({
        parent: 'minecraft:block/loop_a',
      }),
      'assets/minecraft/blockstates/var_cycle.json': JSON.stringify({
        variants: { '': { model: 'minecraft:block/var_loop' } },
      }),
      'assets/minecraft/models/block/var_loop.json': JSON.stringify({
        parent: 'minecraft:block/cube_all',
        textures: { all: '#a', a: '#b', b: '#a' },
      }),
      'assets/minecraft/blockstates/slab.json': JSON.stringify({
        variants: { '': { model: 'minecraft:block/slab' } },
      }),
      'assets/minecraft/models/block/slab.json': JSON.stringify({
        elements: [
          { from: [0, 0, 0], to: [16, 8, 16], faces: { up: { texture: 'block/w_high' } } },
        ],
      }),
      'assets/minecraft/blockstates/cropped.json': JSON.stringify({
        variants: { '': { model: 'minecraft:block/cropped' } },
      }),
      'assets/minecraft/models/block/cropped.json': JSON.stringify({
        elements: [
          {
            from: [0, 0, 0],
            to: [16, 16, 16],
            faces: { up: { texture: 'block/w_high', uv: [0, 0, 8, 8] } },
          },
        ],
      }),
      'assets/minecraft/textures/block/panel_on.png': PNG,
      'assets/minecraft/textures/block/w_low.png': PNG,
      'assets/minecraft/textures/block/w_high.png': PNG,
    });

    const resolver = createResolver([pack]);

    const panel = await resolver.resolve(
      { id: 'minecraft:panel', properties: { level: 2, active: true } },
      3,
    );
    expect(panel).toEqual({
      pack: 'java-edge',
      path: 'assets/minecraft/textures/block/panel_on.png',
      turns: 1, // uvlock suppresses model y:90 turn, keeps uv rotation 90 (1 turn)
    });

    const weighted = await resolver.resolve({ id: 'minecraft:weighted', properties: {} }, 3);
    expect(weighted?.path).toBe('assets/minecraft/textures/block/w_high.png');

    expect(
      await resolver.resolve({ id: 'minecraft:parent_cycle', properties: {} }, 3),
    ).toBeUndefined();
    expect(
      await resolver.resolve({ id: 'minecraft:var_cycle', properties: {} }, 3),
    ).toBeUndefined();
    expect(await resolver.resolve({ id: 'minecraft:slab', properties: {} }, 3)).toBeUndefined();
    expect(await resolver.resolve({ id: 'minecraft:cropped', properties: {} }, 3)).toBeUndefined();

    expect(resolver.warnings.some((w) => w.includes('representative'))).toBe(true);
    expect(resolver.warnings.some((w) => w.includes('parent cycle'))).toBe(true);
    expect(resolver.warnings.some((w) => w.includes('variable cycle'))).toBe(true);
    expect(resolver.warnings.some((w) => w.includes('Non-full-cube'))).toBe(true);
    expect(resolver.warnings.some((w) => w.includes('Cropped UV'))).toBe(true);
  });
});
