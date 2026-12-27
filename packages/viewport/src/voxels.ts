import * as T from 'three';
import type { VoxelPreview, XYZ } from '@owf/client';
import type { Display } from './index';
import { createWorkplane, validWorkplane, type Workplane } from './workplane';
import { shapeFaces, type DrawQuad } from './shapes';
import { buildTextures, faceUV, TileCache, type Textures } from './textures';
import type { PackSource } from '@owf/client';
import { pageLod, type LodCamera, type LodStats } from './lod';
import { terrainProxy } from './lod-surface';

export type BlockHit = { at: XYZ; page: XYZ; local: XYZ; face: number; state: number };
const tones: [RegExp, number][] = [
  [/grass_block|moss|grass_path/, 0x80a84c],
  [/leaves|grass|fern|vine|sapling|cactus/, 0x456e38],
  [/water|prismarine/, 0x348cbe],
  [/glass|ice/, 0x86c9da],
  [/lava|magma|fire/, 0xe96e26],
  [/mud|dirt|farmland|soul_sand/, 0x805741],
  [/snow|quartz|white|birch/, 0xe2e2d8],
  [/sand|end_stone/, 0xdbc585],
  [/gold|yellow|glowstone|torch/, 0xf3b741],
  [/diamond|cyan/, 0x2bbaba],
  [/black|obsidian|coal/, 0x292535],
  [/deepslate|gray|basalt/, 0x50515b],
  [/log|wood|spruce|dark_oak/, 0x855732],
  [/planks|oak|chest|barrel/, 0xb18251],
  [/red|brick_block|^bricks|terracotta/, 0xb05940],
  [/stone|gravel|andesite|iron/, 0x90949a],
];
export function blockColor(id: string): number {
  const path = id.slice(id.indexOf(':') + 1);
  const found = tones.find(([re]) => re.test(path));
  if (found) return found[1];
  let n = 17;
  for (const c of id) n = (Math.imul(n, 31) + c.charCodeAt(0)) | 0;
  return new T.Color().setHSL(((n >>> 0) % 360) / 360, 0.24, 0.47).getHex();
}

// The two triangles of a quad can represent many cells. Clamp edge hits to that
// rectangle so an exact hit on a seam cannot select a neighbouring empty cell.
export function locateCell(page: XYZ, q: DrawQuad, point: T.Vector3): BlockHit {
  const axis = q[3] >> 1;
  const local: XYZ = [q[0], q[1], q[2]];
  const at: XYZ = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const width = [1, q[4], q[5]][(i + 3 - axis) % 3]!;
    if (!q.corner)
      local[i] = T.MathUtils.clamp(Math.floor(point.getComponent(i)), q[i]!, q[i]! + width - 1);
    at[i] = page[i]! * 16 + local[i]!;
  }
  return { at, page, local, face: q[3], state: q[6] };
}

const faceShade = [0.81, 0.86, 0.6, 1, 0.77, 0.91];
export function pageGeometry(quads: DrawQuad[], colors: T.Color[]) {
  const geo = new T.BufferGeometry();
  const pos = new Float32Array(quads.length * 12),
    normals = new Float32Array(pos.length),
    tints = new Float32Array(pos.length);
  const uv = new Float32Array(quads.length * 8);
  const indices = new Uint32Array(quads.length * 6);
  quads.forEach((q, i) => {
    const axis = q[3] >> 1,
      u = (axis + 1) % 3,
      v = (axis + 2) % 3,
      positive = q[3] % 2;
    const offset = i * 4;
    const shade = faceShade[q[3]]!;
    const color = colors[q[6]]!;
    for (let k = 0; k < 4; k++) {
      const j = (offset + k) * 3;
      const a = k === 1 || k === 2 ? q[4] : 0,
        b = k > 1 ? q[5] : 0;
      pos[j + axis] = q[axis]! + (q.corner?.[axis] ?? positive);
      pos[j + u] = q[u]! + a + (q.corner?.[u] ?? 0);
      pos[j + v] = q[v]! + b + (q.corner?.[v] ?? 0);
      normals[j + axis] = positive ? 1 : -1;
      uv[2 * (offset + k)] = a;
      uv[2 * (offset + k) + 1] = b;
      tints[j] = color.r * shade;
      tints[j + 1] = color.g * shade;
      tints[j + 2] = color.b * shade;
    }
    const order = positive ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
    for (let k = 0; k < 6; k++) indices[i * 6 + k] = offset + order[k]!;
  });
  geo.setAttribute('position', new T.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new T.BufferAttribute(normals, 3));
  geo.setAttribute('color', new T.BufferAttribute(tints, 3));
  geo.setAttribute('uv', new T.BufferAttribute(uv, 2));
  geo.setAttribute('surface', new T.BufferAttribute(new Float32Array(pos.length).fill(-1), 3));
  geo.setIndex(new T.BufferAttribute(indices, 1));
  geo.computeBoundingBox();
  return geo;
}

// One active window per renderer. Keep its compiled shaders for the viewport
// lifetime, while terrain buffers and atlas contents belong to a single load.
export function createVoxelMaterials() {
  const lit = new T.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
  const flat = new T.MeshBasicMaterial({ vertexColors: true });
  const glass = lit.clone();
  const glassFlat = flat.clone();
  for (const material of [glass, glassFlat]) {
    material.transparent = true;
    material.depthWrite = false;
    material.side = T.DoubleSide;
    material.opacity = 0.48;
  }
  const wire = new T.MeshBasicMaterial({ vertexColors: true, wireframe: true });
  const atlas = { value: null as T.DataArrayTexture | null };
  const frame = { value: 0 };
  // UV coordinates run in block units even on merged rectangles.
  for (const mat of [lit, flat, glass, glassFlat])
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.owfAtlas = atlas;
      shader.uniforms.owfFrame = frame;
      shader.vertexShader =
        'attribute vec3 surface; varying vec3 tileInfo; varying vec2 cellUV;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\ncellUV=uv;tileInfo=surface;',
        );
      shader.fragmentShader =
        'uniform highp sampler2DArray owfAtlas; uniform float owfFrame; varying vec3 tileInfo; varying vec2 cellUV;\n' +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `
      #include <color_fragment>
      if(tileInfo.x>=0.0 && tileInfo.z<3.5){
        float layer = floor(tileInfo.x+0.5)+mod(owfFrame, max(1.0,floor(tileInfo.y+0.5)));
        vec4 texel=texture(owfAtlas,vec3(cellUV,layer));
        if(opacity<1.0){
          diffuseColor.a=0.09+0.65*texel.a;
          texel.rgb=mix(diffuseColor.rgb,texel.rgb,smoothstep(0.0,0.24,texel.a));
        }else if(texel.a<0.35) discard;
        vec3 tint=tileInfo.z>2.5 ? vec3(0.07,0.29,0.88) :
          tileInfo.z>1.5 ? vec3(0.18,0.46,0.075) :
          tileInfo.z>0.5 ? vec3(0.32,0.62,0.13) : vec3(1.0);
        diffuseColor.rgb=texel.rgb*tint;
      }
      vec2 pix=max(fwidth(cellUV),vec2(0.00001));
      vec2 edge=abs(fract(cellUV-0.5)-0.5)/pix;
      float line=1.0-smoothstep(0.1,0.9,min(edge.x,edge.y));
      diffuseColor.rgb*=1.0-0.24*line*(1.0-smoothstep(0.08,0.2,max(pix.x,pix.y)));
    `,
        );
    };
  const cache = new TileCache();
  return {
    lit,
    flat,
    glass,
    glassFlat,
    wire,
    atlas,
    frame,
    cache,
    dispose() {
      cache.clear();
      for (const m of [lit, flat, glass, glassFlat, wire]) m.dispose();
    },
  };
}

export function buildVoxels(
  world: VoxelPreview,
  redraw: () => void,
  previousAnchor?: T.Vector3,
  plane?: Workplane,
  shared?: ReturnType<typeof createVoxelMaterials>,
) {
  const group = new T.Group();
  const materials = shared ?? createVoxelMaterials();
  const { lit, flat, glass, glassFlat, wire, atlas, frame } = materials;
  let textures: Textures | undefined;
  let disposed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  function reset() {
    clearInterval(timer);
    if (atlas.value === textures?.pixels) {
      atlas.value = null;
      frame.value = 0;
    }
    textures?.pixels.dispose();
    textures = undefined;
  }
  const colors = world.palette.map((m) => new T.Color(blockColor(m.id)));
  const bounds = plane && validWorkplane(plane) ? plane : world;
  const anchor =
    previousAnchor?.clone() ??
    new T.Vector3(
      (bounds.min[0] + bounds.max[0] + 1) / 2,
      bounds.min[1],
      (bounds.min[2] + bounds.max[2] + 1) / 2,
    );
  const batches = world.pages.flatMap(({ at, quads, parts }) => {
    const opaque: DrawQuad[] = [],
      blended: DrawQuad[] = [];
    function add(q: DrawQuad) {
      (world.palette[q[6]]!.layer === 'blend' ? blended : opaque).push(q);
    }
    quads.forEach(add);
    for (const part of parts ?? []) shapeFaces(part, world.palette[part[3]]!).forEach(add);
    return [
      { at, quads: opaque, blend: false, terrain: !blended.length && !parts?.length },
      { at, quads: blended, blend: true },
    ].filter((p) => p.quads.length);
  });
  const meshes = batches.map(({ at, quads, blend }, i) => {
    const mesh = new T.Mesh<T.BufferGeometry, T.Material>(pageGeometry(quads, colors), lit);
    mesh.position.fromArray(at).multiplyScalar(16).sub(anchor);
    mesh.userData.page = i;
    mesh.castShadow = !blend;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  });
  // With a small scene (or just one detailed building) leave the original
  // geometry and its buffers alone at every zoom level.
  const large =
    world.pages.length >= 8 &&
    Math.max(world.max[0] - world.min[0] + 1, world.max[2] - world.min[2] + 1) >= 48;
  const fullTriangles = batches.reduce((n, b) => n + 2 * b.quads.length, 0);
  const lod = meshes.map((mesh, i) => {
    const batch = batches[i]!;
    if (!large || batch.blend || batch.quads.length < 2) return;
    return pageLod(mesh, batch.quads, () => {
      const quads = batch.terrain && terrainProxy(batch.quads, world.palette);
      return quads ? { geometry: pageGeometry(quads, colors), quads } : null;
    });
  });
  // The group is anchored once and never transformed. These CPU-only ray
  // targets share the original buffers, including when a proxy is drawn.
  const targets = meshes.map((mesh, i) => {
    if (!lod[i]) return mesh;
    const target = new T.Mesh(mesh.geometry, mesh.material);
    target.userData = mesh.userData;
    target.position.copy(mesh.position);
    target.updateMatrixWorld();
    return target;
  });
  function updateLod(
    camera: LodCamera,
    height: number,
    enabled: boolean,
    invalidateShadows?: () => void,
  ): LodStats {
    let simplified = 0,
      visibleTriangles = fullTriangles;
    for (const [i, page] of lod.entries()) {
      if (!page) continue;
      const before = meshes[i]!.geometry;
      // Textures may have cutouts even on a nominally solid block. Retain
      // exact positions and UVs while still culling back-facing directions.
      const saved = page.update(camera, height, enabled, !textures);
      if (before !== meshes[i]!.geometry) invalidateShadows?.();
      if (saved > 0) simplified++;
      visibleTriangles -= saved;
    }
    return { total: world.pages.length, simplified, fullTriangles, visibleTriangles };
  }
  const box = new T.Box3().setFromObject(group);
  const workplane = plane && createWorkplane(plane, anchor);
  if (workplane) {
    group.add(workplane.grid);
    box.union(workplane.box);
  }
  if (box.isEmpty())
    box.set(
      new T.Vector3(...world.min).sub(anchor),
      new T.Vector3(...world.max).sub(anchor).addScalar(1),
    );
  function rangeBox(min: XYZ, max: XYZ) {
    return new T.Box3(
      new T.Vector3(...min).sub(anchor),
      new T.Vector3(...max).sub(anchor).addScalar(1),
    );
  }
  function cellBox(hit: BlockHit) {
    const min = new T.Vector3().fromArray(hit.at).sub(anchor);
    return new T.Box3(min, min.clone().addScalar(1));
  }
  function pick(ray: T.Raycaster) {
    const hit = ray.intersectObjects(targets, false)[0];
    if (!hit || hit.faceIndex == null) return null;
    const page = batches[hit.object.userData.page]!;
    const q = page.quads[Math.floor(hit.faceIndex / 2)]!;
    return locateCell(page.at, q, hit.point.sub(hit.object.position));
  }
  return {
    // Exact, read-only meshes are also the input to the occlusion-tested selection pass.
    selectionSurfaces: targets.map((mesh, i) => ({
      geometry: mesh.geometry,
      position: mesh.position,
      at: batches[i]!.at,
      blend: batches[i]!.blend,
    })),
    workplane,
    updateLod,
    group,
    anchor,
    rangeBox,
    box,
    cellBox,
    // Detached annotation previews have one cell per face and no LOD proxies.
    // Recolour in place so a new mask doesn't rebuild geometry or ray targets.
    tintUnitFaces(colorAt: (x: number, y: number, z: number) => number | undefined) {
      const tint = new T.Color();
      for (const [i, mesh] of targets.entries()) {
        const { at, quads } = batches[i]!;
        const attr = mesh.geometry.getAttribute('color');
        const surface = mesh.geometry.getAttribute('surface');
        for (let j = 0; j < quads.length; j++) {
          const q = quads[j]!;
          if (q[4] > 1 || q[5] > 1) continue;
          const hex = colorAt(at[0] * 16 + q[0], at[1] * 16 + q[1], at[2] * 16 + q[2]);
          const base = colors[q[6]]!;
          if (hex === undefined) tint.copy(base);
          else tint.setHex(hex).lerp(base, 0.13);
          tint.multiplyScalar(faceShade[q[3]]!);
          for (let v = j * 4; v < j * 4 + 4; v++) {
            attr.setXYZ(v, tint.r, tint.g, tint.b);
            // Reserve bit 2 above the four biome tint values for semantic
            // colours. A late texture upload must never hide a warning.
            surface.setZ(v, (Math.max(0, surface.getZ(v)) & 3) + (hex === undefined ? 0 : 4));
          }
        }
        attr.needsUpdate = surface.needsUpdate = true;
      }
    },
    async applyPacks(packs: readonly PackSource[], limit: number, signal: AbortSignal) {
      if (!packs.length) materials.cache.clear();
      const next = packs.length
        ? await buildTextures({ ...world, pages: batches }, packs, limit, signal, materials.cache)
        : undefined;
      if (signal.aborted || disposed) {
        next?.pixels.dispose();
        return;
      }
      reset();
      textures = next;
      atlas.value = next?.pixels ?? null;
      for (const [i, mesh] of targets.entries()) {
        const attr = mesh.geometry.getAttribute('surface');
        const uv = mesh.geometry.getAttribute('uv');
        batches[i]!.quads.forEach((q, j) => {
          const surface = next?.report.surfaces.get(q[6] * 6 + q[3]);
          const tint =
            surface?.tint === 'water'
              ? 3
              : surface?.tint === 'foliage'
                ? 2
                : surface?.tint === 'grass'
                  ? 1
                  : 0;
          for (let k = 0; k < 4; k++) {
            const vertex = j * 4 + k;
            attr.setXYZ(
              vertex,
              surface?.layer ?? -1,
              surface?.frames ?? 1,
              tint + (attr.getZ(vertex) >= 4 ? 4 : 0),
            );
            uv.setXY(
              vertex,
              ...faceUV(
                q[3],
                (k === 1 || k === 2 ? q[4] : 0) + (q.corner?.[((q[3] >> 1) + 1) % 3] ?? 0),
                (k > 1 ? q[5] : 0) + (q.corner?.[((q[3] >> 1) + 2) % 3] ?? 0),
                surface?.turns ?? 0,
              ),
            );
          }
        });
        attr.needsUpdate = uv.needsUpdate = true;
      }
      if (next?.animated)
        timer = setInterval(() => {
          if (document.hidden) return;
          frame.value = (frame.value + 1) % 65536;
          redraw();
        }, 125);
      redraw();
      return next?.report;
    },
    pick,
    target(ray: T.Raycaster): { at: XYZ; hit?: BlockHit } | null {
      const hit = pick(ray);
      if (hit) return { at: hit.at, hit };
      const at = workplane?.pick(ray.ray);
      return at ? { at } : null;
    },
    display(mode: Display) {
      for (const mesh of meshes) {
        const blend = batches[mesh.userData.page]!.blend;
        mesh.material =
          mode === 'wire'
            ? wire
            : mode === 'lit'
              ? blend
                ? glass
                : lit
              : blend
                ? glassFlat
                : flat;
      }
    },
    dispose() {
      disposed = true;
      reset();
      workplane?.dispose();
      for (const page of lod) page?.dispose();
      for (const mesh of targets) mesh.geometry.dispose();
      if (!shared) materials.dispose();
    },
  };
}
