import * as T from 'three';
import {
  createResolver,
  type FaceIndex,
  type FaceTexture,
  type PackSource,
  type StateKey,
  type VoxelPreview,
} from '@owf/client';

export type Surface = FaceTexture & {
  layer: number;
  frames: number;
  sourceName: string;
  thumbnail: string;
};
export type TextureReport = {
  surfaces: Map<number, Surface>;
  missing: string[];
  matched: number;
  total: number;
  layers: number;
  failed: number;
  warnings: readonly string[];
};
export type Textures = { pixels: T.DataArrayTexture; report: TextureReport; animated: boolean };

const names = ['west', 'east', 'down', 'up', 'north', 'south'];
const aliases: Record<string, string> = {
  stonebrick: 'stone_bricks',
  grass: 'grass_block',
  cobblestone_wall: 'cobblestone',
  water: 'water_still',
  flowing_water: 'water_flow',
  lava: 'lava_still',
  flowing_lava: 'lava_flow',
  dirt_path: 'dirt_path_side',
  short_grass: 'short_grass',
  snow_block: 'snow',
  bricks: 'bricks',
};
const bedrock: Record<string, string> = {
  stone_bricks: 'stonebrick',
  bricks: 'brick',
  oak_planks: 'planks_oak',
  oak_log: 'log_oak',
  oak_leaves: 'leaves_oak',
  gold_block: 'gold_block',
};

// Conventional filenames for packs that have no resolvable model for this face.
export function directFace(
  pack: PackSource,
  state: StateKey,
  face: FaceIndex,
): FaceTexture | undefined {
  const [namespace, raw] = state.id.split(':');
  if (
    !namespace ||
    !raw ||
    !/^[-a-zA-Z0-9_.]+$/.test(namespace) ||
    !/^[a-zA-Z0-9_./-]+$/.test(raw) ||
    raw.includes('..')
  )
    return;
  const java = pack.edition === 'java';
  const folder = java ? 'assets/' + namespace + '/textures/block/' : 'textures/blocks/';
  const vanilla = namespace === 'minecraft';
  const id = vanilla && Object.hasOwn(aliases, raw) ? aliases[raw]! : raw;
  const base = !java && vanilla && Object.hasOwn(bedrock, id) ? bedrock[id]! : id;
  const axis = state.properties.axis ?? state.properties.pillar_axis ?? 'y';
  const along = axis === 'x' ? 0 : axis === 'z' ? 2 : 1;
  const end = face >> 1 === along;
  const candidates: string[] = [];
  let tint: FaceTexture['tint'];
  let turns: FaceTexture['turns'] = 0;
  // Legacy Bedrock families store the variant in the native state, not in the ID.
  if (
    vanilla &&
    raw === 'planks' &&
    typeof state.properties.wood_type === 'string' &&
    /^[a-z_]+$/.test(state.properties.wood_type)
  ) {
    const wood = state.properties.wood_type;
    candidates.push(java ? wood + '_planks' : 'planks_' + wood);
  }
  if (
    vanilla &&
    typeof state.properties.color === 'string' &&
    /^[a-z_]+$/.test(state.properties.color)
  ) {
    const color = state.properties.color;
    const names: Record<string, string> = {
      concrete: 'concrete',
      concrete_powder: 'concrete_powder',
      stained_glass: 'glass',
      stained_glass_pane: 'glass',
      stained_hardened_clay: 'hardened_clay',
    };
    if (Object.hasOwn(names, raw))
      candidates.push(
        java
          ? (color === 'silver' ? 'light_gray' : color) +
              '_' +
              (raw === 'stained_hardened_clay' ? 'terracotta' : raw)
          : names[raw] + '_' + color,
      );
  }
  if (vanilla && !java && raw.endsWith('_wool'))
    candidates.push('wool_colored_' + raw.slice(0, -5).replace('light_gray', 'silver'));
  if (vanilla && id === 'grass_block') {
    const grass = java ? 'grass_block' : 'grass';
    candidates.push(face === 2 ? 'dirt' : grass + (face === 3 ? '_top' : '_side'));
    if (face === 3) tint = 'grass';
  } else if (/(_log|_stem|_pillar|_hyphae)$/.test(id)) {
    if (end) candidates.push(base + '_top');
    else if (along === 0 || (along === 2 && face < 2)) turns = 1;
  } else {
    if (vanilla && id.endsWith('_leaves') && !/^(birch|spruce|azalea|cherry)/.test(id))
      tint = 'foliage';
    if (vanilla && id.startsWith('water_')) tint = 'water';
    if (face === 3) candidates.push(base + '_top');
    else if (face === 2) candidates.push(base + '_bottom', base + '_top');
    else if (state.properties.facing === names[face]) candidates.push(base + '_front');
    if (face !== 2 && face !== 3) candidates.push(base + '_side');
  }
  candidates.push(base, raw);
  if (vanilla && /_(stairs|slab|wall|fence)$/.test(raw)) {
    const stem = raw.replace(/_(stairs|slab|wall|fence)$/, '');
    candidates.push(stem + '_planks', stem, stem + 's');
  }
  for (const name of candidates) {
    const path = folder + name + '.png';
    if (pack.paths.has(path)) return { pack: pack.key, path, turns, tint };
  }
}

export function faceUV(face: number, u: number, v: number, turns: number) {
  // PNG row 0 is the top. Quad axes are cyclic: YZ, ZX, XY.
  let s = face === 1 ? -v : face === 4 ? -u : face === 5 ? u : v;
  let t = face === 3 ? u : face >= 4 ? -v : -u;
  for (let i = 0; i < turns; i++) [s, t] = [t, -s];
  return [s, t] as const;
}

const size = 64;
const stride = size * size * 4;
export async function decodeTile(bytes: Uint8Array) {
  if (bytes.length < 24 || new DataView(bytes.buffer, bytes.byteOffset).getUint32(0) !== 0x89504e47)
    throw new Error('PNG 无效');
  const header = new DataView(bytes.buffer, bytes.byteOffset);
  const w = header.getUint32(16),
    h = header.getUint32(20);
  if (!w || !h || w > 2048 || h > 8192 || w * h > 4194304) throw new Error('贴图尺寸超过上限');
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.imageSmoothingEnabled = false;
    const frames = h % w === 0 ? Math.min(h / w, 32) : 1;
    const pixels = new Uint8Array(stride * frames);
    let thumbnail = '';
    for (let i = 0; i < frames; i++) {
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(bitmap, 0, i * w, w, frames > 1 ? w : h, 0, 0, size, size);
      pixels.set(ctx.getImageData(0, 0, size, size).data, i * stride);
      if (i === 0) thumbnail = canvas.toDataURL();
    }
    return { pixels, frames, thumbnail };
  } finally {
    bitmap.close();
  }
}

/** Shared priority and corrupt-resource fallback order for the viewport and material grid. */
export function* faceCandidates(
  packs: readonly PackSource[],
  state: StateKey,
  idx: FaceIndex,
  mapped: FaceTexture | undefined,
) {
  const owner = mapped && packs.find((p) => p.key === mapped.pack);
  let useLower = false;
  for (const pack of packs) {
    // A lower pack's model can reference a higher pack's PNG. Follow the
    // resolved path even when the PNG name differs from the block ID.
    if (pack === owner) useLower = true;
    const sameEdition = owner && owner.edition === pack.edition;
    const face =
      mapped && sameEdition && pack.paths.has(mapped.path)
        ? { ...mapped, pack: pack.key }
        : sameEdition && !useLower
          ? undefined
          : directFace(pack, state, idx);
    if (!face) continue;
    yield { pack, face };
  }
}

export async function buildTextures(
  world: VoxelPreview,
  packs: readonly PackSource[],
  limit: number,
  signal: AbortSignal,
): Promise<Textures> {
  const report: TextureReport = {
    surfaces: new Map(),
    missing: [],
    matched: 0,
    total: 0,
    layers: 0,
    failed: 0,
    warnings: [],
  };
  const resolver = createResolver(packs);
  const visible = new Map<number, number>();
  for (const page of world.pages)
    for (const q of page.quads) {
      const key = q[6] * 6 + q[3];
      visible.set(key, (visible.get(key) ?? 0) + q[4] * q[5]);
    }
  const slots = new Map<string, { layer: number; frames: number; thumbnail: string } | null>();
  const pixels = new Uint8Array(Math.min(limit, 512) * stride);
  let animated = false;
  for (const [key, area] of [...visible].sort((a, b) => b[1] - a[1])) {
    signal.throwIfAborted();
    const state = world.palette[Math.floor(key / 6)]!;
    const idx = (key % 6) as FaceIndex;
    report.total += area;
    const mapped = await resolver.resolve(state, idx);
    for (const { pack, face } of faceCandidates(packs, state, idx, mapped)) {
      signal.throwIfAborted();
      const address = pack.key + '/' + face.path;
      if (!slots.has(address) && report.layers * stride < pixels.length) {
        try {
          const bytes = await pack.read(face.path);
          if (!bytes) throw new Error('缺少 PNG');
          const tile = await decodeTile(bytes);
          const frames = report.layers + tile.frames <= pixels.length / stride ? tile.frames : 1;
          slots.set(address, { layer: report.layers, frames, thumbnail: tile.thumbnail });
          pixels.set(tile.pixels.subarray(0, frames * stride), report.layers * stride);
          report.layers += frames;
          animated ||= frames > 1;
        } catch {
          slots.set(address, null);
          report.failed++;
        }
      }
      const slot = slots.get(address);
      if (!slot) continue;
      report.surfaces.set(key, { ...face, ...slot, sourceName: pack.name });
      report.matched += area;
      break;
    }
    if (
      !report.surfaces.has(key) &&
      report.missing.length < 100 &&
      !report.missing.includes(state.id)
    )
      report.missing.push(state.id);
  }
  report.warnings = resolver.warnings;
  const layers = Math.max(1, report.layers);
  const texture = new T.DataArrayTexture(pixels.slice(0, layers * stride), size, size, layers);
  texture.colorSpace = T.SRGBColorSpace;
  texture.wrapS = texture.wrapT = T.RepeatWrapping;
  texture.magFilter = T.NearestFilter;
  texture.minFilter = T.NearestMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return { pixels: texture, report, animated };
}
