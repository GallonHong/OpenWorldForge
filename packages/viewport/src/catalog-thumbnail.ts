import { shapeFaces } from './shapes';
import { createResolver, type PackSource, type StateKey } from '@owf/client';
import { decodeTile, faceCandidates } from './textures';

function createLoader(packs: readonly PackSource[]) {
  const resolver = createResolver(packs);
  const images = new Map<string, Promise<string | undefined>>();
  async function read(pack: PackSource, path: string) {
    try {
      const bytes = await pack.read(path);
      return bytes && (await decodeTile(bytes)).thumbnail;
    } catch {
      return undefined;
    }
  }
  return async (state: StateKey) => {
    for (const idx of [4, 3, 5, 0, 1, 2] as const) {
      const mapped = await resolver.resolve(state, idx);
      for (const { pack, face } of faceCandidates(packs, state, idx, mapped)) {
        const key = pack.key + '/' + face.path;
        let image = images.get(key);
        if (!image) {
          if (images.size >= 512) images.delete(images.keys().next().value!);
          image = read(pack, face.path);
          images.set(key, image);
        }
        const src = await image;
        if (src) return { src, turns: face.turns, source: pack.name + '/' + face.path };
      }
    }
  };
}

// An immutable pack stack owns both the model cache and decoded PNGs. Reordering creates a new stack.
const loaders = new WeakMap<readonly PackSource[], ReturnType<typeof createLoader>>();
export async function catalogThumbnail(packs: readonly PackSource[], state: StateKey) {
  if (!packs.length) return;
  let load = loaders.get(packs);
  if (!load) {
    load = createLoader(packs);
    loaders.set(packs, load);
  }
  return load(state);
}

// Project the viewport's actual stair/slab boxes, including orientation and inner/outer corners.
export function thumbnailFaces(state: StateKey) {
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
      return { points, shade: [0.32, 0, 0.14][axis]!, depth: x + y + z + (q[4] + q[5]) / 2 };
    })
    .sort((a, b) => a.depth - b.depth);
}
