import { describe, expect, it } from 'vitest';
import { createSchematic } from '../index';
import type { SceneBlock } from '../scene';
import { decodeExtra, encodeExtra } from './index';

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PALETTE_POOL = [
  'minecraft:stone',
  'minecraft:oak_planks',
  'minecraft:cobblestone',
  'minecraft:oak_slab[type=bottom,waterlogged=false]',
  'minecraft:oak_slab[type=top,waterlogged=true]',
  'minecraft:oak_stairs[facing=north,half=bottom,shape=straight,waterlogged=false]',
  'minecraft:oak_stairs[facing=west,half=top,shape=inner_left,waterlogged=true]',
  'create:copycat_panel[facing=east,waterlogged=false]',
  'minecraft:glass',
  'minecraft:spruce_log[axis=y]',
  'minecraft:brick_stairs[facing=south,half=bottom,shape=outer_right,waterlogged=false]',
  'minecraft:birch_planks',
  'minecraft:andesite',
  'minecraft:granite',
  'minecraft:diorite',
  'minecraft:deepslate',
  'minecraft:moss_block',
  'minecraft:tuff',
];

function canonical(blocks: readonly SceneBlock[]) {
  return blocks
    .map((b) => [b.x, b.y, b.z, b.state] as const)
    .sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[0] - b[0]);
}

describe('Deterministic seeded random round-trip regression (M9)', () => {
  it('round-trips 80 seeded asymmetric .nbt and .litematic cases', async () => {
    const rng = mulberry32(0x0f1a2026);
    for (let i = 0; i < 80; i++) {
      const width = 1 + Math.floor(rng() * 9);
      const height = 1 + Math.floor(rng() * 6);
      const length = 1 + Math.floor(rng() * 9);
      const volume = width * height * length;
      const ox = -12 + Math.floor(rng() * 25);
      const oy = -8 + Math.floor(rng() * 17);
      const oz = -12 + Math.floor(rng() * 25);
      const paletteCount =
        i % 5 === 0 ? Math.min(PALETTE_POOL.length, 17) : 1 + Math.floor(rng() * 8);

      const used = new Set<number>();
      const targetBlocks = Math.floor(rng() * Math.min(volume, 28));
      const blocks: SceneBlock[] = [];
      for (let b = 0; b < targetBlocks; b++) {
        const x = Math.floor(rng() * width);
        const y = Math.floor(rng() * height);
        const z = Math.floor(rng() * length);
        const key = x + width * (z + length * y);
        if (used.has(key)) continue;
        used.add(key);
        const state = PALETTE_POOL[Math.floor(rng() * paletteCount)]!;
        blocks.push({ x, y, z, state });
      }

      const format = i % 2 === 0 ? 'nbt' : 'litematic';
      const splitX = width > 1 && i % 4 === 1 ? 1 + Math.floor(rng() * (width - 1)) : 0;
      const regions =
        format === 'litematic' && splitX > 0
          ? [
              {
                name: 'R1',
                position: [ox, oy, oz] as const,
                size: [splitX, height, length] as const,
              },
              {
                name: 'R2',
                position: [ox + width - 1, oy + height - 1, oz + length - 1] as const,
                size: [-(width - splitX), -height, -length] as const,
              },
            ]
          : undefined;

      const doc = {
        ...createSchematic({ width, height, length }),
        offset: [ox, oy, oz] as const,
        ...(regions ? { regions } : {}),
      };

      const encoded = await encodeExtra(format, doc, blocks);
      const decoded = await decodeExtra(format, encoded.bytes);
      expect(decoded.size).toEqual(doc.size);
      expect(decoded.offset).toEqual(format === 'nbt' ? [0, 0, 0] : doc.offset);
      if (regions) {
        expect(decoded.regions).toEqual(regions);
      }
      expect(canonical(decoded.blocks)).toEqual(canonical(blocks));
    }
  });
});
