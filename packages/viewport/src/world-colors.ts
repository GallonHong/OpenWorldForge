import { createResolver, type PackSource } from '@owf/client';
import { faceCandidates, decodeTile } from './textures';
import type { BrowserTile } from '../../client/src/world-browser/desktop';

// First animation frame. Ignore cutout pixels; neutral vanilla faces need tint.
export function meanColor(pixels: Uint8Array, tint?: 'grass' | 'foliage' | 'water') {
  let r = 0,
    g = 0,
    b = 0,
    total = 0,
    neutral = true;
  for (let i = 0; i < Math.min(64 * 64 * 4, pixels.length); i += 4) {
    const a = pixels[i + 3]!;
    if (a < 32) continue;
    r += pixels[i]! * a;
    g += pixels[i + 1]! * a;
    b += pixels[i + 2]! * a;
    total += a;
    if (
      Math.max(Math.abs(pixels[i]! - pixels[i + 1]!), Math.abs(pixels[i + 2]! - pixels[i + 1]!)) >
      12
    )
      neutral = false;
  }
  if (!total) return;
  const base =
    neutral && tint ? { grass: 0x91bd59, foliage: 0x77ab48, water: 0x3f76e4 }[tint] : 0xffffff;
  const mix = (n: number, shift: number) =>
    Math.round(((n / total) * ((base >> shift) & 255)) / 255);
  return (mix(r, 16) << 16) | (mix(g, 8) << 8) | mix(b, 0);
}

/** Retain a small top-face atlas for close map views. Direction matches top UVs. */
export function topPattern(
  pixels: Uint8Array,
  turns: number,
  tint?: 'grass' | 'foliage' | 'water',
) {
  const mean = meanColor(pixels, tint);
  if (mean === undefined) return;
  const rgb = new Uint32Array(64);
  const block = new Uint8Array(8 * 8 * 4);
  for (let v = 0; v < 8; v++)
    for (let u = 0; u < 8; u++) {
      let a = u,
        b = v;
      for (let j = 0; j < turns; j++) [a, b] = [b, 7 - a];
      for (let row = 0; row < 8; row++) {
        const i = ((b * 8 + row) * 64 + a * 8) * 4;
        block.set(pixels.subarray(i, i + 32), row * 32);
      }
      rgb[v * 8 + u] = meanColor(block, tint) ?? mean;
    }
  return { mean, rgb };
}

export function worldColors(packs: readonly PackSource[]) {
  const resolver = createResolver(packs);
  const colors = new Map<string, ReturnType<typeof topPattern>>();
  async function load(id: string, signal: AbortSignal) {
    const state = { id, properties: {} };
    const mapped = await resolver.resolve(state, 3).catch(() => undefined);
    for (const { pack, face } of faceCandidates(packs, state, 3, mapped)) {
      signal.throwIfAborted();
      try {
        const bytes = await pack.read(face.path);
        signal.throwIfAborted();
        if (!bytes) continue;
        const value = topPattern((await decodeTile(bytes)).pixels, face.turns, face.tint);
        if (value !== undefined) return value;
      } catch {
        signal.throwIfAborted();
      }
    }
  }
  return {
    color: (id: string) => colors.get(id)?.mean,
    texture: (id: string) => colors.get(id)?.rgb,
    async prepare(tiles: readonly BrowserTile[], signal: AbortSignal, extra?: readonly string[]) {
      const ids = new Set<string>(extra);
      for (const tile of tiles) {
        for (const id of tile.blocks) ids.add(id);
        for (const id of tile.profilePalette ?? []) ids.add(id);
      }
      // Local, bounded work. A huge modded palette falls back to the block legend.
      let count = 0;
      for (const id of ids) {
        if (colors.has(id) || id === 'minecraft:air') continue;
        if (colors.size >= 4096 || count++ >= 128) break;
        const rgb = await load(id, signal);
        signal.throwIfAborted();
        colors.set(id, rgb);
      }
    },
  };
}
