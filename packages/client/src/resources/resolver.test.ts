import { describe, expect, it } from 'vitest';
import type { FaceIndex, PackSource, StateKey } from './types';
import { createResolver } from './resolver';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

interface CountingPack extends PackSource {
  readonly readCounts: Map<string, number>;
  totalReads(): number;
}

function makePack(
  key: string,
  edition: 'java' | 'bedrock',
  files: Record<string, string | Uint8Array>,
): CountingPack {
  const encoder = new TextEncoder();
  const data = new Map<string, Uint8Array>();
  const readCounts = new Map<string, number>();
  for (const [path, value] of Object.entries(files)) {
    data.set(path, typeof value === 'string' ? encoder.encode(value) : value);
  }
  return {
    key,
    name: key,
    edition,
    paths: new Set(data.keys()),
    readCounts,
    totalReads() {
      let total = 0;
      for (const n of readCounts.values()) {
        total += n;
      }
      return total;
    },
    async read(path: string): Promise<Uint8Array | undefined> {
      readCounts.set(path, (readCounts.get(path) ?? 0) + 1);
      await Promise.resolve();
      return data.get(path);
    },
  };
}

describe('createResolver cross-edition acceptance', () => {
  it('handles empty packs, missing textures, malformed JSON, traversal paths, and cycles safely', async () => {
    const emptyResolver = createResolver([]);
    expect(
      await emptyResolver.resolve({ id: 'minecraft:stone', properties: {} }, 0),
    ).toBeUndefined();
    expect(emptyResolver.warnings).toHaveLength(0);

    const hostile = makePack('hostile', 'java', {
      'assets/minecraft/blockstates/broken.json': '{invalid',
      'assets/minecraft/blockstates/escape.json': JSON.stringify({
        variants: { '': { model: 'minecraft:../../etc/passwd' } },
      }),
      'assets/minecraft/blockstates/http_ref.json': JSON.stringify({
        variants: { '': { model: 'http://example.com/model' } },
      }),
      'assets/minecraft/blockstates/bad_tex.json': JSON.stringify({
        variants: { '': { model: 'minecraft:block/bad_tex' } },
      }),
      'assets/minecraft/models/block/bad_tex.json': JSON.stringify({
        parent: 'minecraft:block/cube_all',
        textures: { all: 'block/../../../secret' },
      }),
      'assets/minecraft/blockstates/backslash.json': JSON.stringify({
        variants: { '': { model: 'minecraft:block/backslash' } },
      }),
      'assets/minecraft/models/block/backslash.json': JSON.stringify({
        parent: 'minecraft:block/cube_all',
        textures: { all: 'block\\stone' },
      }),
      'assets/minecraft/blockstates/missing_png.json': JSON.stringify({
        variants: { '': { model: 'minecraft:block/missing_png' } },
      }),
      'assets/minecraft/models/block/missing_png.json': JSON.stringify({
        parent: 'minecraft:block/cube_all',
        textures: { all: 'block/does_not_exist' },
      }),
      'assets/minecraft/blockstates/parent_loop.json': JSON.stringify({
        variants: { '': { model: 'minecraft:block/parent_loop' } },
      }),
      'assets/minecraft/models/block/parent_loop.json': JSON.stringify({
        parent: 'minecraft:block/parent_loop',
      }),
    });

    const resolver = createResolver([hostile]);
    for (const id of [
      'minecraft:broken',
      'minecraft:escape',
      'minecraft:http_ref',
      'minecraft:bad_tex',
      'minecraft:backslash',
      'minecraft:missing_png',
      'minecraft:parent_loop',
      '../outside',
      'http://evil.example/block',
    ]) {
      expect(await resolver.resolve({ id, properties: {} }, 3), id).toBeUndefined();
    }

    expect(resolver.warnings.some((w) => w.includes('Malformed JSON'))).toBe(true);
    expect(resolver.warnings.some((w) => w.includes('unsafe'))).toBe(true);
    expect(resolver.warnings.some((w) => w.includes('parent cycle'))).toBe(true);
  });

  it('coalesces concurrent duplicate state requests and enforces interleaved edition priority', async () => {
    const bedrockHigh = makePack('bedrock-high', 'bedrock', {
      'blocks.json': JSON.stringify({
        grass_block: { textures: { up: 'br_grass_top' } },
      }),
      'textures/terrain_texture.json': JSON.stringify({
        texture_data: {
          br_grass_top: { textures: 'textures/blocks/br_grass_top' },
        },
      }),
      'textures/blocks/br_grass_top.png': PNG,
    });
    const javaMid = makePack('java-mid', 'java', {
      'assets/minecraft/blockstates/grass_block.json': JSON.stringify({
        variants: { '': { model: 'minecraft:block/grass_block' } },
      }),
      'assets/minecraft/models/block/grass_block.json': JSON.stringify({
        parent: 'minecraft:block/cube_bottom_top',
        textures: {
          top: 'block/grass_top',
          bottom: 'block/dirt',
          side: 'block/grass_side',
        },
      }),
      'assets/minecraft/textures/block/grass_top.png': PNG,
      'assets/minecraft/textures/block/dirt.png': PNG,
      'assets/minecraft/textures/block/grass_side.png': PNG,
    });

    const resolver = createResolver([bedrockHigh, javaMid]);
    const state: StateKey = { id: 'minecraft:grass_block', properties: {} };

    // Fire 12 concurrent requests covering all 6 faces twice.
    const results = await Promise.all(
      ([0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5] as FaceIndex[]).map((face) =>
        resolver.resolve(state, face),
      ),
    );

    // Top face comes from higher-priority Bedrock pack; others fall back to Java pack.
    expect(results[3]).toEqual({
      pack: 'bedrock-high',
      path: 'textures/blocks/br_grass_top.png',
      turns: 0,
      tint: 'grass',
    });
    expect(results[2]).toEqual({
      pack: 'java-mid',
      path: 'assets/minecraft/textures/block/dirt.png',
      turns: 0,
    });
    expect(results[0]).toEqual({
      pack: 'java-mid',
      path: 'assets/minecraft/textures/block/grass_side.png',
      turns: 0,
    });

    // Underlying pack files were each read exactly once despite 12 concurrent calls.
    expect(bedrockHigh.readCounts.get('blocks.json')).toBe(1);
    expect(bedrockHigh.readCounts.get('textures/terrain_texture.json')).toBe(1);
    expect(javaMid.readCounts.get('assets/minecraft/blockstates/grass_block.json')).toBe(1);
    expect(javaMid.readCounts.get('assets/minecraft/models/block/grass_block.json')).toBe(1);
  });

  it('resolves 1024 distinct states stably across two passes with bounded reads', async () => {
    const STATE_COUNT = 1024;
    const files: Record<string, string | Uint8Array> = {};
    const states: StateKey[] = [];

    for (let i = 0; i < STATE_COUNT; i += 1) {
      const name = `tile_${i}`;
      files[`assets/owf/blockstates/${name}.json`] = JSON.stringify({
        variants: {
          'rot=0': { model: `owf:block/${name}` },
          'rot=90': { model: `owf:block/${name}`, y: 90 },
        },
      });
      files[`assets/owf/models/block/${name}.json`] = JSON.stringify({
        parent: 'minecraft:block/cube_all',
        textures: { all: `owf:block/${name}` },
      });
      files[`assets/owf/textures/block/${name}.png`] = PNG;
      states.push({ id: `owf:${name}`, properties: { rot: i % 2 === 0 ? 0 : 90 } });
    }

    const pack = makePack('bench-java', 'java', files);
    const resolver = createResolver([pack]);

    const t0 = performance.now();
    const pass1: string[] = [];
    for (const state of states) {
      for (let f = 0; f < 6; f += 1) {
        const res = await resolver.resolve(state, f as FaceIndex);
        expect(res).toBeDefined();
        expect(res?.pack).toBe('bench-java');
        pass1.push(`${res?.pack}:${res?.path}:${res?.turns}:${res?.tint ?? ''}`);
      }
    }
    const pass1Ms = performance.now() - t0;
    const readsAfterPass1 = pack.totalReads();

    const t1 = performance.now();
    const pass2: string[] = [];
    for (const state of states) {
      for (let f = 0; f < 6; f += 1) {
        const res = await resolver.resolve(state, f as FaceIndex);
        pass2.push(`${res?.pack}:${res?.path}:${res?.turns}:${res?.tint ?? ''}`);
      }
    }
    const pass2Ms = performance.now() - t1;
    const readsAfterPass2 = pack.totalReads();

    expect(pass2).toEqual(pass1);
    // Exactly 1 blockstate + 1 model read per state; 0 additional reads on pass 2.
    expect(readsAfterPass1).toBe(STATE_COUNT * 2);
    expect(readsAfterPass2).toBe(readsAfterPass1);
    expect(resolver.warnings).toHaveLength(0);

    console.info(
      `[P1-RES-01 bench] states=${STATE_COUNT} face_resolves=${STATE_COUNT * 6 * 2} pass1_reads=${readsAfterPass1} pass2_reads=${readsAfterPass2 - readsAfterPass1} pass1_ms=${pass1Ms.toFixed(2)} pass2_ms=${pass2Ms.toFixed(2)}`,
    );
  });
});
