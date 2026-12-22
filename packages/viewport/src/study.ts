import * as T from 'three';

export const partIds = ['house', 'roof', 'trees', 'fence', 'land', 'water', 'plants'] as const;
export type PartId = (typeof partIds)[number];
export type SceneId = PartId | 'scene';

export interface PartInfo {
  center: number[];
  size: number[];
  count: number;
  colors: { hex: string; count: number }[];
}

// Renderer fixture in block units. One instanced mesh per independently visible part.
export function createStudy() {
  type Instance = { matrix: T.Matrix4; color: number };
  const parts = new Map(partIds.map((id) => [id, [] as Instance[]]));
  let part: PartId = 'land';
  const box = (color: number, x: number, y: number, z: number, w = 1, h = 1, d = 1) => {
    parts
      .get(part)!
      .push({ matrix: new T.Matrix4().makeScale(w, h, d).setPosition(x, y + h / 2, z), color });
  };
  // Repeatable surface variations. Keep the same scene for desktop and browser tests.
  let seed = 17;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const pick = (palette: number[]) => palette[Math.floor(random() * palette.length)]!;
  const wood = 0x73412a,
    beam = 0x422b24,
    pine = 0x295547,
    cream = 0xffdfa1,
    light = 0xffbb55;
  const grass = [0x8ea555, 0x8b9e4d, 0x748f48, 0x97ae5b];
  const slate = [0x707378, 0x858687, 0x63686e];
  const roof = [0xa83d24, 0xc05329, 0xb64a27, 0xc66131];
  const pond = (x: number, z: number) =>
    x >= 4 && z >= -1 && z < 7 && (x - 7) ** 2 + (z - 3) ** 2 < 18;
  for (let x = -10; x <= 10; x++)
    for (let z = -8; z <= 8; z++) {
      if (Math.abs(x) + Math.abs(z) > 15 || (x === -10 && z > 2)) continue;
      const lake = pond(x, z);
      const path = z >= 3 && Math.abs(x + 1 + Math.floor((z - 3) / 3)) <= 1;
      const height = lake ? 1.6 : 2.4;
      part = 'land';
      box(pick(slate), x, 0, z, 1, 1.2);
      box(pick([0x82533a, 0x694534, 0x926043]), x, 1.2, z, 1, height - 1.2);
      if (lake) {
        part = 'water';
        box(pick([0x3596a2, 0x318993, 0x439faf]), x, height, z, 1, 0.42);
        if (random() < 0.23) box(0x9cd7ca, x, 2.025, z, 0.58, 0.012, 0.09);
      } else {
        box(path ? pick([0xc19459, 0xe2bc7a, 0xd4a867]) : pick(grass), x, height, z, 1, 0.35);
        if (path || (Math.abs(x + 1) <= 4 && Math.abs(z) <= 4)) continue;
        part = 'plants';
        if (random() < 0.18) {
          box(0x648033, x, 2.75, z, 0.1, 0.36, 0.1);
          box(pick([0xf5e594, 0xe47632, 0xf8fbcb]), x, 3.08, z, 0.29, 0.22, 0.29);
        } else if (random() < 0.08) box(pick(slate), x, 2.75, z, 0.67, 0.37, 0.65);
      }
    }

  // Timber frame, recessed windows and a tiled roof.
  part = 'house';
  const floor = 2.75;
  box(0x71675c, -1, floor, 0, 7, 0.55, 6);
  box(cream, -1, 3.3, 0, 6.8, 3.8, 5.8);
  for (const x of [-4.3, -2.05, 0.05, 2.3])
    for (const z of [-2.91, 2.91]) box(beam, x, 3.3, z, 0.36, 3.9, 0.36);
  for (const y of [3.3, 6.75]) box(wood, -1, y, 0, 7.2, 0.4, 6.2);
  for (const x of [-3.15, 1.15])
    for (const z of [-3, 3]) {
      box(wood, x, 4.15, z, 1.65, 1.96, 0.14);
      for (const dx of [-0.33, 0.33])
        for (const y of [4.36, 5.19]) box(light, x + dx, y, z * 1.035, 0.56, 0.69, 0.12);
      box(beam, x, 4.06, z, 1.9, 0.22, 0.62);
      box(0x568046, x, 4.27, z * 1.08, 1.42, 0.23, 0.22);
    }
  for (const x of [-4.45, 2.45]) {
    box(beam, x, 3.5, 0, 0.27, 3.6, 0.32);
    for (const z of [-1.49, 1.49]) {
      box(wood, x, 4.19, z, 0.16, 1.94, 1.93);
      for (const dz of [-0.38, 0.38])
        for (const y of [4.36, 5.19])
          box(light, x + Math.sign(x) * 0.1, y, z + dz, 0.12, 0.7, 0.67);
      box(beam, x, 4.06, z, 0.62, 0.2, 2.1);
    }
  }
  box(beam, -1, 3.3, 3, 1.96, 3.04, 0.23);
  for (let i = 0; i < 5; i++)
    box(i % 2 ? wood : 0x93532e, -1.64 + i * 0.32, 3.3, 3.15, 0.31, 2.72, 0.16);
  box(light, -0.5, 4.5, 3.3, 0.17, 0.16, 0.15);
  for (let i = 0; i < 2; i++) box(0x9b856c, -1, floor, 3.75 - i * 0.53, 2.48, 0.27 * (i + 1), 0.53);
  part = 'roof';
  for (let i = 0; i < 5; i++) {
    if (i < 4) box(0x95512c, -1, 7 + i * 0.75, 0, 6.9 - 1.65 * i, 0.8, 5.8);
    for (const side of i === 4 ? [0] : [-1, 1]) {
      const x = -1 + (4 - i) * side;
      const y = 6.82 + i * 0.77;
      box(beam, x, y - 0.23, 0, 1.12, 0.55, 7.8);
      for (let z = -3.5; z <= 3.5; z++) box(pick(roof), x, y, z, 1.04, 0.81, 1);
    }
  }
  box(beam, -1, 7.05, 2.97, 0.38, 2.78, 0.26);
  box(0x75463b, 1, 8, -1.8, 1.1, 2.95, 1.1);
  box(0xa86a4d, 1, 10.95, -1.8, 1.4, 0.38, 1.4);
  box(beam, 1, 11.33, -1.8, 0.78, 0.05, 0.78);

  function tree(x: number, z: number, scale: number) {
    box(wood, x, floor, z, 0.78 * scale, 5 * scale, 0.78 * scale);
    for (let i = 0; i < 4; i++) {
      const width = (4.4 - i) * scale;
      const y = floor + (1.65 + i * 1.51) * scale;
      const shade = [0x1d473b, pine, 0x34705a, 0x54845f][i]!;
      box(shade, x, y, z, width, 1.38 * scale, width * 0.61);
      box(shade, x, y, z, width * 0.61, 1.36 * scale, width);
      box(shade, x, y + 1.38 * scale, z, width * 0.62, 0.46 * scale, width * 0.62);
    }
  }
  part = 'trees';
  tree(-7, -4.6, 1.26);
  tree(-7.7, 1, 0.89);
  tree(-6.6, 5.1, 0.64);
  tree(5.5, -4.9, 1.14);
  tree(8.3, -2.2, 0.68);
  tree(0.3, -6.1, 0.87);
  part = 'fence';
  for (const x of [-8, -6, -4, 1, 3, 5, 7]) box(wood, x, floor, 6.8, 0.27, 1.26, 0.27);
  for (const y of [3.12, 3.67]) {
    box(wood, -6, y, 6.8, 4, 0.17, 0.16);
    box(wood, 4, y, 6.8, 6, 0.17, 0.16);
  }
  const geometry = new T.BoxGeometry();
  const material = new T.MeshStandardMaterial({ roughness: 1 });
  const meshes = new Map<PartId, T.InstancedMesh>();
  const bounds = new Map<SceneId, T.Box3>();
  const details = new Map<SceneId, PartInfo>();
  const whole = new T.Box3();
  function record(id: SceneId, box: T.Box3, items: Instance[]) {
    const counts = new Map<number, number>();
    for (const { color } of items) counts.set(color, (counts.get(color) ?? 0) + 1);
    bounds.set(id, box);
    details.set(id, {
      center: box.getCenter(new T.Vector3()).toArray(),
      size: box.getSize(new T.Vector3()).toArray(),
      count: items.length,
      colors: [...counts]
        .sort((a, b) => b[1] - a[1])
        .map(([color, count]) => ({
          hex: '#' + color.toString(16).padStart(6, '0').toUpperCase(),
          count,
        })),
    });
  }
  for (const [id, items] of parts) {
    const mesh = new T.InstancedMesh(geometry, material, items.length);
    items.forEach(({ matrix, color }, i) => {
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, new T.Color(color));
    });
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.computeBoundingBox();
    meshes.set(id, mesh);
    record(id, mesh.boundingBox!, items);
    whole.union(mesh.boundingBox!);
  }
  record('scene', whole, [...parts.values()].flat());
  return {
    meshes,
    details,
    bounds,
    material,
    dispose() {
      meshes.forEach((mesh) => mesh.dispose());
      geometry.dispose();
      material.dispose();
    },
  };
}
