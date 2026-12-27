import {
  createResolver,
  stateParts,
  type FaceTexture,
  type FaceIndex,
  type PackSource,
  type TextureResolver,
} from '@owf/client';
import { decodeTile, faceCandidates, faceUV } from '../textures';
type MaterialSource = { palette: readonly string[] };

type Tile = { rgba: Uint8Array; turns: number; tint: FaceTexture['tint'] };
const side = 64;
const tone = (value: number, tint: number) => {
  const s = value / 255;
  const linear = (s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)) * tint;
  return Math.round(
    255 * (linear <= 0.0031308 ? 12.92 * linear : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055),
  );
};
// Same linear-space multipliers as the viewport shader. The capture is a
// static frame, so an animated PNG always uses its first frame.
const ramps = (
  [
    ['grass', 0.32, 0.62, 0.13],
    ['foliage', 0.18, 0.46, 0.075],
    ['water', 0.07, 0.29, 0.88],
  ] as const
).map(
  ([key, r, g, b]) =>
    [key, [r, g, b].map((t) => Uint8Array.from({ length: 256 }, (_, n) => tone(n, t)))] as const,
);
const tones = new Map(ramps);
// Colour can use a wider footprint than the tagging ray, but the decision
// to hit or pass through a texel must always use its original alpha.
const linear = Float32Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
});
const srgb = (v: number) =>
  Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055));
const levels = new WeakMap<Uint8Array, Uint8Array[]>();
function mipmap(source: Uint8Array, level: number) {
  let chain = levels.get(source);
  if (!chain) {
    chain = [source];
    levels.set(source, chain);
  }
  while (chain.length <= level) {
    const size = side >> chain.length,
      old = chain.at(-1)!,
      out = new Uint8Array(size * size * 4);
    for (let j = 0; j < size; j++)
      for (let i = 0; i < size; i++) {
        const start = 8 * (i + j * size * 2),
          dest = 4 * (i + j * size);
        let red = 0,
          green = 0,
          blue = 0,
          weight = 0;
        for (let k = 0; k < 4; k++) {
          const at = start + 4 * (k & 1) + 8 * size * (k >> 1),
            alpha = old[at + 3]!;
          weight += alpha;
          red += linear[old[at]!]! * alpha;
          green += linear[old[at + 1]!]! * alpha;
          blue += linear[old[at + 2]!]! * alpha;
        }
        if (weight > 0) {
          out[dest] = srgb(red / weight);
          out[dest + 1] = srgb(green / weight);
          out[dest + 2] = srgb(blue / weight);
          out[dest + 3] = Math.max(1, Math.round(weight / 4));
        }
      }
    chain.push(out);
  }
  return chain[level]!;
}
export function sampleTile(
  tile: Tile,
  face: number,
  x: number,
  y: number,
  z: number,
  footprint = 0,
) {
  const axis = face >> 1;
  const [s, t] = faceUV(
    face,
    axis === 0 ? y : axis === 1 ? z : x,
    axis === 0 ? z : axis === 1 ? x : y,
    tile.turns,
  );
  const row = Math.floor((t - Math.floor(t)) * side);
  const col = Math.floor((s - Math.floor(s)) * side);
  const i = 4 * (row * side + col);
  const a = tile.rgba[i + 3]!;
  // The negative sentinel is a hole. It must not win the visible hit test.
  if (a < 0.35 * 255) return -1;
  const level = footprint > 1 / side ? Math.min(6, Math.round(Math.log2(footprint * side))) : 0;
  const pixels = level ? mipmap(tile.rgba, level) : tile.rgba;
  const at = level ? 4 * ((row >> level) * (side >> level) + (col >> level)) : i;
  const r = pixels[at]!,
    g = pixels[at + 1]!,
    b = pixels[at + 2]!;
  const tint = tile.tint && tones.get(tile.tint);
  return tint
    ? (tint[0]![r]! << 16) | (tint[1]![g]! << 8) | tint[2]![b]!
    : (r << 16) | (g << 8) | b;
}

// The cache is scoped to a grant and the exact ordered pack list. Neither
// local pack names, paths, source bytes nor the atlas are in a tool reply.
export class CaptureMaterials {
  private readonly resolver: TextureResolver;
  private readonly tiles = new Map<string, Uint8Array | null>();
  private readonly states = new Map<string, (Tile | undefined)[]>();
  constructor(readonly packs: readonly PackSource[]) {
    this.resolver = createResolver(packs);
  }
  async prepare(src: MaterialSource, signal: AbortSignal, face?: number) {
    // Plans reserve slot zero for air. Extraction palettes start at a real
    // block and need just the face looking towards the orthographic camera.
    for (const raw of src.palette) {
      if (raw === 'minecraft:air' || raw === 'air') continue;
      signal.throwIfAborted();
      const faces: (Tile | undefined)[] = this.states.get(raw) ?? [];
      if (
        face === undefined ? faces.length === 6 && Object.keys(faces).length === 6 : face in faces
      )
        continue;
      const { name: id, properties } = stateParts(raw),
        state = { id, properties };
      for (let i = 0; i < 6; i++) {
        if ((face !== undefined && i !== face) || i in faces) continue;
        const idx = i as FaceIndex;
        const mapped = await this.resolver.resolve(state, idx).catch(() => undefined);
        signal.throwIfAborted();
        let loaded: Tile | undefined;
        for (const { pack, face } of faceCandidates(this.packs, state, idx, mapped)) {
          signal.throwIfAborted();
          const key = pack.key + '\0' + face.path;
          if (!this.tiles.has(key) && this.tiles.size < 512) {
            try {
              const bytes = await pack.read(face.path);
              if (!bytes) throw Error('缺图');
              const tile = await decodeTile(bytes);
              this.tiles.set(key, tile.pixels.slice(0, side * side * 4));
            } catch {
              this.tiles.set(key, null);
            }
          }
          const rgba = this.tiles.get(key);
          if (!rgba) continue;
          loaded = { rgba, tint: face.tint, turns: face.turns };
          break;
        }
        signal.throwIfAborted();
        faces[i] = loaded;
      }
      this.states.set(raw, faces);
    }
    signal.throwIfAborted();
  }
  sampler(src: MaterialSource) {
    return new CaptureSampler(
      src.palette.map((state) => this.states.get(state)),
      src.palette,
    );
  }
}
export class CaptureSampler {
  matched = 0;
  missing = 0;
  clipped = 0;
  private readonly missingById = new Map<number, number>();
  constructor(
    private readonly states: ((Tile | undefined)[] | undefined)[],
    private readonly palette: readonly string[],
  ) {}
  color(
    id: number,
    face: number,
    x: number,
    y: number,
    z: number,
    fallback: number,
    footprint = 0,
  ) {
    const tile = this.states[id]?.[face];
    if (!tile) {
      this.missing++;
      this.missingById.set(id, (this.missingById.get(id) ?? 0) + 1);
      return fallback;
    }
    const color = sampleTile(tile, face, x, y, z, footprint);
    if (color < 0) this.clipped++;
    else this.matched++;
    return color;
  }
  coverage() {
    const total = this.matched + this.missing;
    return {
      mode: 'local',
      matchedPixels: this.matched,
      fallbackPixels: this.missing,
      clippedSamples: this.clipped,
      missingTypes: this.missingById.size,
      missing: [...this.missingById]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 16)
        .map(([id, count]) => ({ block: this.palette[id]?.split('[')[0], count })),
      percent: total ? Math.floor((100 * this.matched) / total) : null,
    };
  }
}
