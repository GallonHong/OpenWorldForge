import {
  createResolver,
  stateParts,
  type FaceTexture,
  type FaceIndex,
  type PackSource,
  type TextureResolver,
} from '@owf/client';
import { decodeTile, faceCandidates, faceUV } from '@owf/viewport';
import type { Runs } from './plan-audit';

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
export function sampleTile(tile: Tile, face: number, x: number, y: number, z: number) {
  const axis = face >> 1;
  const [s, t] = faceUV(
    face,
    axis === 0 ? y : axis === 1 ? z : x,
    axis === 0 ? z : axis === 1 ? x : y,
    tile.turns,
  );
  const i =
    4 * (Math.floor((t - Math.floor(t)) * side) * side + Math.floor((s - Math.floor(s)) * side));
  const a = tile.rgba[i + 3]!;
  // The negative sentinel is a hole. It must not win the visible hit test.
  if (a < 0.35 * 255) return -1;
  const r = tile.rgba[i]!,
    g = tile.rgba[i + 1]!,
    b = tile.rgba[i + 2]!;
  const tint = tile.tint && tones.get(tile.tint);
  return tint
    ? (tint[0]![r]! << 16) | (tint[1]![g]! << 8) | tint[2]![b]!
    : (r << 16) | (g << 8) | b;
}

// The cache is scoped to a grant and the exact ordered pack list. Neither
// local pack names, paths, source bytes nor the atlas are in a tool reply.
export class PlanMaterials {
  private readonly resolver: TextureResolver;
  private readonly tiles = new Map<string, Uint8Array | null>();
  private readonly states = new Map<string, (Tile | undefined)[]>();
  constructor(readonly packs: readonly PackSource[]) {
    this.resolver = createResolver(packs);
  }
  async prepare(src: Runs, signal: AbortSignal) {
    for (const raw of src.palette.slice(1)) {
      if (this.states.has(raw)) continue;
      signal.throwIfAborted();
      const { name: id, properties } = stateParts(raw),
        state = { id, properties };
      const faces: (Tile | undefined)[] = [];
      for (let i = 0; i < 6; i++) {
        const idx = i as FaceIndex;
        const mapped = await this.resolver.resolve(state, idx).catch(() => undefined);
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
          faces[i] = { rgba, tint: face.tint, turns: face.turns };
          break;
        }
      }
      this.states.set(raw, faces);
    }
    signal.throwIfAborted();
  }
  sampler(src: Runs) {
    return new PlanSampler(
      src.palette.map((state) => this.states.get(state)),
      src.palette,
    );
  }
}
export class PlanSampler {
  matched = 0;
  missing = 0;
  clipped = 0;
  private readonly missingById = new Map<number, number>();
  constructor(
    private readonly states: ((Tile | undefined)[] | undefined)[],
    private readonly palette: readonly string[],
  ) {}
  color(id: number, face: number, x: number, y: number, z: number, fallback: number) {
    const tile = this.states[id]?.[face];
    if (!tile) {
      this.missing++;
      this.missingById.set(id, (this.missingById.get(id) ?? 0) + 1);
      return fallback;
    }
    const color = sampleTile(tile, face, x, y, z);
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
