import { shapeFaces } from './shapes';
import { createResolver, type FaceIndex, type PackSource, type StateKey } from '@owf/client';
import { decodeTile, faceCandidates } from './textures';

function createLoader(packs: readonly PackSource[]) {
  const resolver = createResolver(packs);
  const images = new Map<string, ReturnType<typeof read>>();
  async function read(pack: PackSource, path: string) {
    try {
      const bytes = await pack.read(path);
      if (!bytes) return;
      const { thumbnail, pixels } = await decodeTile(bytes);
      // Some packs already bake the biome colour into their icons. Only tint
      // neutral tiles; transparent pixels and subsequent animation frames don't count.
      let neutral = true;
      for (let i = 0; i < 64 * 64 * 4; i += 4) {
        if (
          pixels[i + 3]! > 32 &&
          (Math.abs(pixels[i]! - pixels[i + 1]!) > 12 ||
            Math.abs(pixels[i + 2]! - pixels[i + 1]!) > 12)
        ) {
          neutral = false;
          break;
        }
      }
      return { src: thumbnail, neutral };
    } catch {
      return undefined;
    }
  }
  return async (state: StateKey, requested?: FaceIndex) => {
    const indexes: readonly FaceIndex[] =
      requested === undefined ? [4, 3, 5, 0, 1, 2] : [requested];
    for (const idx of indexes) {
      const mapped = await resolver.resolve(state, idx);
      for (const { pack, face } of faceCandidates(packs, state, idx, mapped)) {
        const key = pack.key + '/' + face.path;
        let image = images.get(key);
        if (!image) {
          if (images.size >= 512) images.delete(images.keys().next().value!);
          image = read(pack, face.path);
          images.set(key, image);
        }
        const tile = await image;
        if (tile)
          return {
            src: tile.src,
            turns: face.turns,
            source: pack.name + '/' + face.path,
            ...(requested !== undefined && tile.neutral && face.tint ? { tint: face.tint } : {}),
          };
      }
    }
  };
}

// An immutable pack stack owns both the model cache and decoded PNGs. Reordering creates a new stack.
const loaders = new WeakMap<readonly PackSource[], ReturnType<typeof createLoader>>();
export async function catalogThumbnail(
  packs: readonly PackSource[],
  state: StateKey,
  face?: FaceIndex,
) {
  if (!packs.length) return;
  let load = loaders.get(packs);
  if (!load) {
    load = createLoader(packs);
    loaders.set(packs, load);
  }
  return load(state, face);
}

export const cubeSides = [3, 5, 1] as const;
type CubeSide = (typeof cubeSides)[number];

// Local UVs follow faceUV from the viewport: top (x,z), south (x,-y),
// east (-z,-y). Project a whole tile before clipping it to a partial shape.
function projection(side: CubeSide, plane = 1) {
  const transform =
    side === 3
      ? [30, 14, -30, 14, 32, 34 - 32 * plane]
      : side === 5
        ? [30, 14, 0, 32, 32 - 30 * plane, 2 + 14 * plane]
        : [30, -14, 0, 32, 2 + 30 * plane, 16 + 14 * plane];
  return `matrix(${transform.map((n, i) => (i < 4 ? n / 64 : n)).join(' ')})`;
}

const fullCube = cubeSides.map((side) => ({
  side,
  transform: projection(side),
  shade: side === 3 ? 0 : side === 5 ? 0.14 : 0.32,
  points: '',
}));

export function cubeThumbnailFaces(state: StateKey) {
  const shapes = projectedShapes(state);
  return shapes.length ? shapes : fullCube;
}

export function thumbnailFaces(state: StateKey) {
  return projectedShapes(state).map(({ points, shade, depth }) => ({ points, shade, depth }));
}

// Project the viewport's actual stair/slab boxes, including orientation and inner/outer corners.
function projectedShapes(state: StateKey) {
  if (
    !/_(stairs|slab)$/.test(state.id) ||
    state.properties.type === 'double' ||
    state.id.includes('double_')
  )
    return [];
  return shapeFaces([0, 0, 0, 0], { ...state, count: 1 })
    .filter((q) => q[3] % 2 === 1)
    .map((q) => {
      const axis = q[3] >> 1,
        u = (axis + 1) % 3,
        v = (axis + 2) % 3;
      const points = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ]
        .map(([du, dv]) => {
          const p = [...q.corner!];
          p[u] = p[u]! + du! * q[4];
          p[v] = p[v]! + dv! * q[5];
          const [x, y, z] = p as [number, number, number];
          return 32 + 30 * (x - z) + ',' + (34 + 14 * (x + z) - 32 * y);
        })
        .join(' ');
      const [x, y, z] = q.corner!;
      const side = q[3] as CubeSide;
      return {
        points,
        side,
        transform: projection(side, q.corner![axis]!),
        shade: [0.32, 0, 0.14][axis]!,
        depth: x + y + z + (q[4] + q[5]) / 2,
      };
    })
    .sort((a, b) => a.depth - b.depth);
}
