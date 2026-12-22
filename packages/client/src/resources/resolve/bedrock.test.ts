import { describe, expect, it } from 'vitest';
import type { FaceIndex, PackSource, StateKey } from '../types';
import { createResolver } from '../resolver';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

function makePack(
  key: string,
  edition: 'java' | 'bedrock',
  files: Record<string, string | Uint8Array>,
): PackSource {
  const encoder = new TextEncoder();
  const data = new Map<string, Uint8Array>();
  for (const [path, value] of Object.entries(files)) {
    data.set(path, typeof value === 'string' ? encoder.encode(value) : value);
  }
  return {
    key,
    name: key,
    edition,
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

describe('Bedrock resource mapping and mixed-edition fallback', () => {
  it('resolves short names, namespaced IDs, all/up/down/side/6-face refs, object/array/variations, and omitted .png', async () => {
    const bedrock = makePack('bedrock-base', 'bedrock', {
      'manifest.json': JSON.stringify({ format_version: 2, header: { name: 'base' } }),
      'blocks.json': JSON.stringify({
        stone: { textures: 'stone_alias' },
        'minecraft:grass': {
          textures: {
            up: 'grass_top',
            down: 'dirt_alias',
            side: 'grass_side',
          },
        },
        'owf:crate': {
          textures: {
            west: 'crate_w',
            east: 'crate_e',
            down: 'crate_d',
            up: 'crate_u',
            north: 'crate_n',
            south: 'crate_s',
          },
        },
      }),
      'textures/terrain_texture.json': JSON.stringify({
        texture_data: {
          stone_alias: { textures: 'textures/blocks/stone' },
          grass_top: { textures: { path: 'textures/blocks/grass_top.png' } },
          dirt_alias: {
            textures: {
              variations: [
                { path: 'textures/blocks/missing_variant' },
                { path: 'textures/blocks/dirt' },
              ],
            },
          },
          grass_side: { textures: ['textures/blocks/grass_side'] },
          crate_w: { textures: 'textures/blocks/crate_w' },
          crate_e: { textures: 'textures/blocks/crate_e' },
          crate_d: { textures: 'textures/blocks/crate_d' },
          crate_u: { textures: 'textures/blocks/crate_u' },
          crate_n: { textures: 'textures/blocks/crate_n' },
          crate_s: { textures: 'textures/blocks/crate_s' },
        },
      }),
      'textures/blocks/stone.png': PNG,
      'textures/blocks/grass_top.png': PNG,
      'textures/blocks/dirt.png': PNG,
      'textures/blocks/grass_side.png': PNG,
      'textures/blocks/crate_w.png': PNG,
      'textures/blocks/crate_e.png': PNG,
      'textures/blocks/crate_d.png': PNG,
      'textures/blocks/crate_u.png': PNG,
      'textures/blocks/crate_n.png': PNG,
      'textures/blocks/crate_s.png': PNG,
    });

    const resolver = createResolver([bedrock]);

    expect(await resolver.resolve({ id: 'minecraft:stone', properties: {} }, 4)).toEqual({
      pack: 'bedrock-base',
      path: 'textures/blocks/stone.png',
      turns: 0,
    });

    const grass = await resolveAllFaces(resolver, { id: 'minecraft:grass', properties: {} });
    expect(grass[3]).toEqual({
      pack: 'bedrock-base',
      path: 'textures/blocks/grass_top.png',
      turns: 0,
      tint: 'grass',
    });
    expect(grass[2]?.path).toBe('textures/blocks/dirt.png');
    expect(grass[0]?.path).toBe('textures/blocks/grass_side.png');

    const crate = await resolveAllFaces(resolver, { id: 'owf:crate', properties: {} });
    expect(crate.map((f) => f?.path)).toEqual([
      'textures/blocks/crate_w.png',
      'textures/blocks/crate_e.png',
      'textures/blocks/crate_d.png',
      'textures/blocks/crate_u.png',
      'textures/blocks/crate_n.png',
      'textures/blocks/crate_s.png',
    ]);
    expect(resolver.warnings.some((w) => w.includes('variations'))).toBe(true);
  });

  it('falls back per-face across Bedrock packs and respects pack order swap', async () => {
    const low = makePack('bedrock-low', 'bedrock', {
      'blocks.json': JSON.stringify({
        grass: { textures: { up: 'grass_top', down: 'dirt', side: 'grass_side' } },
      }),
      'textures/terrain_texture.json': JSON.stringify({
        texture_data: {
          grass_top: { textures: 'textures/blocks/grass_top_low' },
          dirt: { textures: 'textures/blocks/dirt_low' },
          grass_side: { textures: 'textures/blocks/grass_side_low' },
        },
      }),
      'textures/blocks/grass_top_low.png': PNG,
      'textures/blocks/dirt_low.png': PNG,
      'textures/blocks/grass_side_low.png': PNG,
    });

    const high = makePack('bedrock-high', 'bedrock', {
      'blocks.json': JSON.stringify({
        grass: { textures: { up: 'grass_top_alt' } },
      }),
      'textures/terrain_texture.json': JSON.stringify({
        texture_data: {
          grass_top_alt: { textures: 'textures/blocks/grass_top_high' },
        },
      }),
      'textures/blocks/grass_top_high.png': PNG,
    });

    const r1 = createResolver([high, low]);
    const f1 = await resolveAllFaces(r1, { id: 'minecraft:grass', properties: {} });
    expect(f1[3]).toEqual({
      pack: 'bedrock-high',
      path: 'textures/blocks/grass_top_high.png',
      turns: 0,
      tint: 'grass',
    });
    expect(f1[2]?.pack).toBe('bedrock-low');
    expect(f1[0]?.pack).toBe('bedrock-low');

    // Swapping order gives low priority on `up` again.
    const r2 = createResolver([low, high]);
    expect(await r2.resolve({ id: 'minecraft:grass', properties: {} }, 3)).toEqual({
      pack: 'bedrock-low',
      path: 'textures/blocks/grass_top_low.png',
      turns: 0,
      tint: 'grass',
    });
  });

  it('reports TGA-only, animation-only, flipbook PNG first-frame, and missing behavior pack diagnostics', async () => {
    const pack = makePack('bedrock-diag', 'bedrock', {
      'blocks.json': JSON.stringify({
        tga_block: { textures: 'tga_only' },
        anim_only_block: { textures: 'anim_only' },
        anim_png_block: { textures: 'anim_with_png' },
      }),
      'textures/terrain_texture.json': JSON.stringify({
        texture_data: {
          tga_only: { textures: 'textures/blocks/tga_only' },
          anim_with_png: { textures: 'textures/blocks/anim_png' },
        },
      }),
      'textures/flipbook_textures.json': JSON.stringify([
        { atlas_tile: 'anim_only', flipbook_texture: 'textures/blocks/anim_missing' },
        { atlas_tile: 'anim_with_png', flipbook_texture: 'textures/blocks/anim_png' },
      ]),
      'textures/blocks/tga_only.tga': new Uint8Array([0, 0, 2]),
      'textures/blocks/anim_png.png': PNG,
    });

    const resolver = createResolver([pack]);

    expect(
      await resolver.resolve({ id: 'minecraft:tga_block', properties: {} }, 3),
    ).toBeUndefined();
    expect(
      await resolver.resolve({ id: 'minecraft:anim_only_block', properties: {} }, 3),
    ).toBeUndefined();
    expect(
      await resolver.resolve({ id: 'owf:needs_behavior_pack', properties: {} }, 3),
    ).toBeUndefined();

    expect(await resolver.resolve({ id: 'minecraft:anim_png_block', properties: {} }, 3)).toEqual({
      pack: 'bedrock-diag',
      path: 'textures/blocks/anim_png.png',
      turns: 0,
    });

    expect(resolver.warnings.some((w) => w.includes('TGA'))).toBe(true);
    expect(resolver.warnings.some((w) => w.includes('animation-only'))).toBe(true);
    expect(resolver.warnings.some((w) => w.includes('first frame'))).toBe(true);
    expect(resolver.warnings.some((w) => w.includes('behavior pack'))).toBe(true);
  });

  it('supports mixed Java and Bedrock packs ordered strictly by priority', async () => {
    const java = makePack('java-pack', 'java', {
      'assets/minecraft/blockstates/stone.json': JSON.stringify({
        variants: { '': { model: 'minecraft:block/stone' } },
      }),
      'assets/minecraft/models/block/stone.json': JSON.stringify({
        parent: 'minecraft:block/cube_all',
        textures: { all: 'block/stone' },
      }),
      'assets/minecraft/textures/block/stone.png': PNG,
    });
    const bedrock = makePack('bedrock-pack', 'bedrock', {
      'blocks.json': JSON.stringify({ stone: { textures: 'stone' } }),
      'textures/terrain_texture.json': JSON.stringify({
        texture_data: { stone: { textures: 'textures/blocks/stone' } },
      }),
      'textures/blocks/stone.png': PNG,
    });

    const brFirst = createResolver([bedrock, java]);
    expect((await brFirst.resolve({ id: 'minecraft:stone', properties: {} }, 3))?.pack).toBe(
      'bedrock-pack',
    );

    const javaFirst = createResolver([java, bedrock]);
    expect((await javaFirst.resolve({ id: 'minecraft:stone', properties: {} }, 3))?.pack).toBe(
      'java-pack',
    );
  });
});
