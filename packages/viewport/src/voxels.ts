import * as T from 'three';
import type { VoxelPreview, XYZ, Quad } from '@owf/client';
import type { Display } from './index';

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
export function locateCell(page: XYZ, q: Quad, point: T.Vector3): BlockHit {
  const axis = q[3] >> 1;
  const local: XYZ = [q[0], q[1], q[2]];
  const at: XYZ = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const width = [1, q[4], q[5]][(i + 3 - axis) % 3]!;
    local[i] = T.MathUtils.clamp(Math.floor(point.getComponent(i)), q[i]!, q[i]! + width - 1);
    at[i] = page[i]! * 16 + local[i]!;
  }
  return { at, page, local, face: q[3], state: q[6] };
}

export function pageGeometry(quads: Quad[], colors: T.Color[]) {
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
    const shade = [0.81, 0.86, 0.6, 1, 0.77, 0.91][q[3]]!;
    const color = colors[q[6]]!;
    for (let k = 0; k < 4; k++) {
      const j = (offset + k) * 3;
      const a = k === 1 || k === 2 ? q[4] : 0,
        b = k > 1 ? q[5] : 0;
      pos[j + axis] = q[axis]! + positive;
      pos[j + u] = q[u]! + a;
      pos[j + v] = q[v]! + b;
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
  geo.setIndex(new T.BufferAttribute(indices, 1));
  geo.computeBoundingBox();
  return geo;
}

export function buildVoxels(world: VoxelPreview) {
  const group = new T.Group();
  const lit = new T.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
  const flat = new T.MeshBasicMaterial({ vertexColors: true });
  const wire = new T.MeshBasicMaterial({ vertexColors: true, wireframe: true });
  // UV coordinates run in block units even on merged rectangles.
  for (const mat of [lit, flat])
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader =
        'varying vec2 cellUV;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\ncellUV=uv;',
        );
      shader.fragmentShader =
        'varying vec2 cellUV;\n' +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `
      #include <color_fragment>
      vec2 pix=max(fwidth(cellUV),vec2(0.00001));
      vec2 edge=abs(fract(cellUV-0.5)-0.5)/pix;
      float line=1.0-smoothstep(0.1,0.9,min(edge.x,edge.y));
      diffuseColor.rgb*=1.0-0.24*line*(1.0-smoothstep(0.08,0.2,max(pix.x,pix.y)));
    `,
        );
    };
  const colors = world.palette.map((m) => new T.Color(blockColor(m.id)));
  const anchor = new T.Vector3(
    (world.min[0] + world.max[0] + 1) / 2,
    world.min[1],
    (world.min[2] + world.max[2] + 1) / 2,
  );
  const meshes = world.pages.map(({ at, quads }, i) => {
    const mesh = new T.Mesh<T.BufferGeometry, T.Material>(pageGeometry(quads, colors), lit);
    mesh.position.fromArray(at).multiplyScalar(16).sub(anchor);
    mesh.userData.page = i;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  });
  const box = new T.Box3().setFromObject(group);
  function cellBox(hit: BlockHit) {
    const min = new T.Vector3().fromArray(hit.at).sub(anchor);
    return new T.Box3(min, min.clone().addScalar(1));
  }
  return {
    group,
    box,
    cellBox,
    pick(ray: T.Raycaster) {
      const hit = ray.intersectObjects(meshes, false)[0];
      if (!hit || hit.faceIndex == null) return null;
      const page = world.pages[hit.object.userData.page]!;
      const q = page.quads[Math.floor(hit.faceIndex / 2)]!;
      return locateCell(page.at, q, hit.point.sub(hit.object.position));
    },
    display(mode: Display) {
      for (const mesh of meshes)
        mesh.material = mode === 'lit' ? lit : mode === 'wire' ? wire : flat;
    },
    dispose() {
      for (const mesh of meshes) mesh.geometry.dispose();
      lit.dispose();
      flat.dispose();
      wire.dispose();
    },
  };
}
