// Deterministic synthetic GLB and OBJ test fixtures (zero external binary assets).
// Includes the exact P1-16 contract sample: asymmetric 3x2x5 porch with windowed thin wall.
import type { MaterialInfo, Rgba } from './types';

interface FixtureBox {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly material: string;
}

interface FixtureDef {
  readonly name: string;
  readonly materials: Readonly<
    Record<string, { readonly baseColor: Rgba; readonly alphaMode: 'OPAQUE' | 'BLEND' }>
  >;
  readonly boxes: readonly FixtureBox[];
  /** Optional open quad strip faces (used for open-mesh hollow tests). */
  readonly quads?: readonly {
    readonly pts: readonly [
      readonly [number, number, number],
      readonly [number, number, number],
      readonly [number, number, number],
      readonly [number, number, number],
    ];
    readonly material: string;
  }[];
}

function boxToQuads(b: FixtureBox) {
  const [x0, y0, z0] = b.min;
  const [x1, y1, z1] = b.max;
  return [
    {
      pts: [
        [x0, y0, z0],
        [x1, y0, z0],
        [x1, y0, z1],
        [x0, y0, z1],
      ] as const,
      material: b.material,
    }, // bottom
    {
      pts: [
        [x0, y1, z0],
        [x0, y1, z1],
        [x1, y1, z1],
        [x1, y1, z0],
      ] as const,
      material: b.material,
    }, // top
    {
      pts: [
        [x0, y0, z0],
        [x0, y1, z0],
        [x1, y1, z0],
        [x1, y0, z0],
      ] as const,
      material: b.material,
    }, // -Z
    {
      pts: [
        [x0, y0, z1],
        [x1, y0, z1],
        [x1, y1, z1],
        [x0, y1, z1],
      ] as const,
      material: b.material,
    }, // +Z
    {
      pts: [
        [x0, y0, z0],
        [x0, y0, z1],
        [x0, y1, z1],
        [x0, y1, z0],
      ] as const,
      material: b.material,
    }, // -X
    {
      pts: [
        [x1, y0, z0],
        [x1, y1, z0],
        [x1, y1, z1],
        [x1, y0, z1],
      ] as const,
      material: b.material,
    }, // +X
  ];
}

function buildGlbFromFixture(
  def: FixtureDef,
  options?: { nodeMatrix?: readonly number[]; addDegenerate?: boolean },
): Uint8Array {
  const matNames = Object.keys(def.materials);
  const quads = [...def.boxes.flatMap(boxToQuads), ...(def.quads ?? [])];

  // Group triangles per material so each primitive keeps its own material/alphaMode.
  const prims = matNames
    .map((mName, matIdx) => {
      const mQuads = quads.filter((q) => q.material === mName);
      if (mQuads.length === 0) return null;
      const positions: number[] = [];
      const indices: number[] = [];
      for (const q of mQuads) {
        const base = positions.length / 3;
        for (const p of q.pts) {
          positions.push(p[0], p[1], p[2]);
        }
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
      if (options?.addDegenerate && matIdx === 0) {
        const base = positions.length / 3;
        positions.push(0, 0, 0, 0, 0, 0, 0, 0, 0);
        indices.push(base, base + 1, base + 2);
      }
      return { matIdx, positions, indices };
    })
    .filter((p): p is NonNullable<typeof p> => p !== null);

  const chunks: Uint8Array[] = [];
  let offset = 0;
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  const gltfPrimitives: object[] = [];

  const pushAligned = (data: Uint8Array) => {
    const start = offset;
    chunks.push(data);
    offset += data.byteLength;
    const pad = (4 - (offset % 4)) % 4;
    if (pad > 0) {
      chunks.push(new Uint8Array(pad));
      offset += pad;
    }
    return start;
  };

  for (const p of prims) {
    const posBuf = new Float32Array(p.positions);
    const posOffset = pushAligned(new Uint8Array(posBuf.buffer));
    const posBvIdx = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: posOffset,
      byteLength: posBuf.byteLength,
      target: 34962,
    });
    const posAccIdx = accessors.length;
    accessors.push({
      bufferView: posBvIdx,
      componentType: 5126,
      count: p.positions.length / 3,
      type: 'VEC3',
    });

    const idxBuf = new Uint16Array(p.indices);
    const idxOffset = pushAligned(new Uint8Array(idxBuf.buffer));
    const idxBvIdx = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: idxOffset,
      byteLength: idxBuf.byteLength,
      target: 34963,
    });
    const idxAccIdx = accessors.length;
    accessors.push({
      bufferView: idxBvIdx,
      componentType: 5123,
      count: p.indices.length,
      type: 'SCALAR',
    });

    gltfPrimitives.push({
      attributes: { POSITION: posAccIdx },
      indices: idxAccIdx,
      material: p.matIdx,
      mode: 4,
    });
  }

  const binData = new Uint8Array(offset);
  let cursor = 0;
  for (const c of chunks) {
    binData.set(c, cursor);
    cursor += c.byteLength;
  }

  const nodeObj = options?.nodeMatrix ? { mesh: 0, matrix: options.nodeMatrix } : { mesh: 0 };

  const gltfJson = JSON.stringify({
    asset: { version: '2.0', generator: 'OpenWorldForge-P1-16' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [nodeObj],
    meshes: [{ name: def.name, primitives: gltfPrimitives }],
    materials: matNames.map((name) => {
      const m = def.materials[name]!;
      return {
        name,
        alphaMode: m.alphaMode,
        pbrMetallicRoughness: { baseColorFactor: [...m.baseColor] },
      };
    }),
    buffers: [{ byteLength: binData.byteLength }],
    bufferViews,
    accessors,
  });

  const jsonRaw = new TextEncoder().encode(gltfJson);
  const jsonPad = (4 - (jsonRaw.byteLength % 4)) % 4;
  const jsonPadded = new Uint8Array(jsonRaw.byteLength + jsonPad);
  jsonPadded.set(jsonRaw);
  jsonPadded.fill(0x20, jsonRaw.byteLength);

  const totalLen = 12 + 8 + jsonPadded.byteLength + 8 + binData.byteLength;
  const glb = new Uint8Array(totalLen);
  const view = new DataView(glb.buffer);
  view.setUint32(0, 0x46546c67, true); // glTF
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  view.setUint32(12, jsonPadded.byteLength, true);
  view.setUint32(16, 0x4e4f534a, true); // JSON
  glb.set(jsonPadded, 20);
  const binHeader = 20 + jsonPadded.byteLength;
  view.setUint32(binHeader, binData.byteLength, true);
  view.setUint32(binHeader + 4, 0x004e4942, true); // BIN
  glb.set(binData, binHeader + 8);
  return glb;
}

function buildObjFromFixture(def: FixtureDef): {
  readonly text: string;
  readonly materials: Readonly<Record<string, Partial<MaterialInfo>>>;
} {
  const lines: string[] = [`# OpenWorldForge P1-16 synthetic fixture: ${def.name}`];
  const quads = [...def.boxes.flatMap(boxToQuads), ...(def.quads ?? [])];
  let vBase = 1;
  let lastMat = '';
  for (const q of quads) {
    if (q.material !== lastMat) {
      lines.push(`usemtl ${q.material}`);
      lastMat = q.material;
    }
    for (const p of q.pts) {
      lines.push(`v ${p[0]} ${p[1]} ${p[2]}`);
    }
    lines.push(`f ${vBase} ${vBase + 1} ${vBase + 2} ${vBase + 3}`);
    vBase += 4;
  }
  const materials: Record<string, Partial<MaterialInfo>> = {};
  for (const [k, v] of Object.entries(def.materials)) {
    materials[k] = { name: k, baseColor: v.baseColor, alphaMode: v.alphaMode };
  }
  return { text: lines.join('\n') + '\n', materials };
}

/**
 * Exact P1-16 contract asymmetric 3x2x5 porch + thin windowed wall:
 * - Bounding extent: X=[0..3], Y=[0..2], Z=[0..5] -> exact 3x2x5 voxels at 1 block/meter
 * - Doorway left open at x=1, y=0..1, z=4 (south face)
 * - Window hole left open on west thin wall at x=0, y=1, z=2
 * - Translucent glass pane on east wall at x=2, y=1, z=2
 */
export const PORCH_3X2X5_FIXTURE: FixtureDef = {
  name: 'porch-3x2x5',
  materials: {
    stone_frame: { baseColor: [0.48, 0.48, 0.48, 1], alphaMode: 'OPAQUE' },
    oak_trim: { baseColor: [0.64, 0.51, 0.31, 1], alphaMode: 'OPAQUE' },
    window_glass: { baseColor: [0.69, 0.84, 0.9, 0.35], alphaMode: 'BLEND' },
  },
  boxes: [],
  quads: [
    // Asymmetric thin-wall shell quads kept centered inside target cells so voxel dimensions stay 3x2x5.
    // West thin wall (x=0.5) with window opening at z=2, y=1
    {
      pts: [
        [0.5, 0.1, 0.1],
        [0.5, 0.1, 4.9],
        [0.5, 0.85, 4.9],
        [0.5, 0.85, 0.1],
      ],
      material: 'stone_frame',
    },
    {
      pts: [
        [0.5, 1.15, 0.1],
        [0.5, 1.15, 1.85],
        [0.5, 1.9, 1.85],
        [0.5, 1.9, 0.1],
      ],
      material: 'stone_frame',
    },
    {
      pts: [
        [0.5, 1.15, 3.15],
        [0.5, 1.15, 4.9],
        [0.5, 1.9, 4.9],
        [0.5, 1.9, 3.15],
      ],
      material: 'stone_frame',
    },
    // North back wall (z=0.5)
    {
      pts: [
        [0.5, 0.1, 0.5],
        [2.5, 0.1, 0.5],
        [2.5, 1.9, 0.5],
        [0.5, 1.9, 0.5],
      ],
      material: 'stone_frame',
    },
    // East porch posts (x=2.5) with translucent glass at z=2, y=1
    {
      pts: [
        [2.5, 0.1, 0.1],
        [2.5, 0.1, 0.85],
        [2.5, 1.9, 0.85],
        [2.5, 1.9, 0.1],
      ],
      material: 'oak_trim',
    },
    {
      pts: [
        [2.5, 0.1, 4.15],
        [2.5, 0.1, 4.9],
        [2.5, 1.9, 4.9],
        [2.5, 1.9, 4.15],
      ],
      material: 'oak_trim',
    },
    {
      pts: [
        [2.5, 1.15, 2.15],
        [2.5, 1.15, 2.85],
        [2.5, 1.9, 2.85],
        [2.5, 1.9, 2.15],
      ],
      material: 'window_glass',
    },
    // South porch flank leaving doorway open at x=1, y=0..1, z=4
    {
      pts: [
        [0.1, 0.1, 4.5],
        [0.85, 0.1, 4.5],
        [0.85, 1.9, 4.5],
        [0.1, 1.9, 4.5],
      ],
      material: 'oak_trim',
    },
    {
      pts: [
        [2.15, 0.1, 4.5],
        [2.9, 0.1, 4.5],
        [2.9, 1.9, 4.5],
        [2.15, 1.9, 4.5],
      ],
      material: 'oak_trim',
    },
    // Floor step corner on north-west side keeping doorway floor clear
    {
      pts: [
        [0.1, 0.1, 0.1],
        [2.9, 0.1, 0.1],
        [2.9, 0.1, 3.85],
        [0.1, 0.1, 3.85],
      ],
      material: 'stone_frame',
    },
    // Explicit upper envelope marker inside Y=1 row on east post ensures exact height=2
    {
      pts: [
        [0.1, 1.9, 0.1],
        [2.9, 1.9, 0.1],
        [2.9, 1.9, 0.85],
        [0.1, 1.9, 0.85],
      ],
      material: 'oak_trim',
    },
  ],
};

export const BRIDGE_RAILING_FIXTURE: FixtureDef = {
  name: 'bridge-railing',
  materials: {
    deck: { baseColor: [0.52, 0.52, 0.52, 1], alphaMode: 'OPAQUE' },
    railing: { baseColor: [0.17, 0.18, 0.56, 1], alphaMode: 'OPAQUE' },
  },
  boxes: [],
  quads: [
    // Elevated bridge deck at y=1.5 spanning x=0..3, z=0..5 (clearance below y=0 stays open)
    {
      pts: [
        [0.1, 1.5, 0.1],
        [2.9, 1.5, 0.1],
        [2.9, 1.5, 4.9],
        [0.1, 1.5, 4.9],
      ],
      material: 'deck',
    },
    // Thin railings on west (x=0.5) and east (x=2.5) at y=2.5
    {
      pts: [
        [0.5, 2.1, 0.1],
        [0.5, 2.1, 4.9],
        [0.5, 2.9, 4.9],
        [0.5, 2.9, 0.1],
      ],
      material: 'railing',
    },
    {
      pts: [
        [2.5, 2.1, 0.1],
        [2.5, 2.1, 4.9],
        [2.5, 2.9, 4.9],
        [2.5, 2.9, 0.1],
      ],
      material: 'railing',
    },
    // Support foot at z=0, y=0.5 so bounding box starts at y=0
    {
      pts: [
        [0.1, 0.1, 0.1],
        [2.9, 0.1, 0.1],
        [2.9, 0.9, 0.9],
        [0.1, 0.9, 0.9],
      ],
      material: 'deck',
    },
  ],
};

export const CLOSED_CUBE_FIXTURE: FixtureDef = {
  name: 'closed-cube',
  materials: {
    stone: { baseColor: [0.49, 0.49, 0.49, 1], alphaMode: 'OPAQUE' },
  },
  boxes: [{ min: [0, 0, 0], max: [4, 4, 4], material: 'stone' }],
};

export const OPEN_BOX_FIXTURE: FixtureDef = {
  name: 'open-box',
  materials: {
    timber: { baseColor: [0.64, 0.51, 0.31, 1], alphaMode: 'OPAQUE' },
  },
  boxes: [],
  quads: [
    // Missing top face -> open mesh, must remain hollow in auto mode
    {
      pts: [
        [0.5, 0.5, 0.5],
        [3.5, 0.5, 0.5],
        [3.5, 0.5, 3.5],
        [0.5, 0.5, 3.5],
      ],
      material: 'timber',
    },
    {
      pts: [
        [0.5, 0.5, 0.5],
        [3.5, 0.5, 0.5],
        [3.5, 3.5, 0.5],
        [0.5, 3.5, 0.5],
      ],
      material: 'timber',
    },
    {
      pts: [
        [0.5, 0.5, 3.5],
        [3.5, 0.5, 3.5],
        [3.5, 3.5, 3.5],
        [0.5, 3.5, 3.5],
      ],
      material: 'timber',
    },
    {
      pts: [
        [0.5, 0.5, 0.5],
        [0.5, 0.5, 3.5],
        [0.5, 3.5, 3.5],
        [0.5, 3.5, 0.5],
      ],
      material: 'timber',
    },
    {
      pts: [
        [3.5, 0.5, 0.5],
        [3.5, 0.5, 3.5],
        [3.5, 3.5, 3.5],
        [3.5, 3.5, 0.5],
      ],
      material: 'timber',
    },
  ],
};

export function createFixtureGlb(
  kind: 'porch' | 'railing' | 'cube' | 'open-box' | 'transformed',
): Uint8Array {
  if (kind === 'porch') return buildGlbFromFixture(PORCH_3X2X5_FIXTURE);
  if (kind === 'railing') return buildGlbFromFixture(BRIDGE_RAILING_FIXTURE);
  if (kind === 'cube') return buildGlbFromFixture(CLOSED_CUBE_FIXTURE);
  if (kind === 'open-box') return buildGlbFromFixture(OPEN_BOX_FIXTURE);
  // Negative-determinant mirror + 90-degree Y rotation + translation + degenerate triangle.
  return buildGlbFromFixture(PORCH_3X2X5_FIXTURE, {
    nodeMatrix: [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, -10, 64, -5, 1],
    addDegenerate: true,
  });
}

export function createFixtureObj(kind: 'porch' | 'railing' | 'cube' | 'open-box') {
  if (kind === 'porch') return buildObjFromFixture(PORCH_3X2X5_FIXTURE);
  if (kind === 'railing') return buildObjFromFixture(BRIDGE_RAILING_FIXTURE);
  if (kind === 'cube') return buildObjFromFixture(CLOSED_CUBE_FIXTURE);
  return buildObjFromFixture(OPEN_BOX_FIXTURE);
}

/**
 * Assemble a minimal self-contained GLB embedding a PNG image in its BIN chunk and TEXCOORD_0 UVs.
 */
async function packTexturedWallGlb(pngBytes: Uint8Array): Promise<Uint8Array> {
  // 4-voxel wide x 2-voxel tall wall lying on Z=0.5 plane (from X=0..4, Y=0..2).
  const pos = new Float32Array([0.1, 0.1, 0.5, 3.9, 0.1, 0.5, 3.9, 1.9, 0.5, 0.1, 1.9, 0.5]);
  const uv = new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]);
  const idx = new Uint16Array([0, 1, 2, 0, 2, 3]);

  const posBytes = new Uint8Array(pos.buffer);
  const uvBytes = new Uint8Array(uv.buffer);
  const idxBytes = new Uint8Array(idx.buffer);
  const pad4 = (n: number) => (n + 3) & ~3;

  const offPos = 0;
  const offUv = pad4(offPos + posBytes.byteLength);
  const offIdx = pad4(offUv + uvBytes.byteLength);
  const offImg = pad4(offIdx + idxBytes.byteLength);
  const binLen = pad4(offImg + pngBytes.byteLength);
  const bin = new Uint8Array(binLen);
  bin.set(posBytes, offPos);
  bin.set(uvBytes, offUv);
  bin.set(idxBytes, offIdx);
  bin.set(pngBytes, offImg);

  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: 0, TEXCOORD_0: 1 },
            indices: 2,
            material: 0,
          },
        ],
      },
    ],
    materials: [
      {
        name: 'textured-wall',
        alphaMode: 'OPAQUE',
        pbrMetallicRoughness: {
          baseColorFactor: [1, 1, 1, 1],
          baseColorTexture: { index: 0 },
        },
      },
    ],
    textures: [{ source: 0 }],
    images: [{ mimeType: 'image/png', bufferView: 3 }],
    bufferViews: [
      { buffer: 0, byteOffset: offPos, byteLength: posBytes.byteLength },
      { buffer: 0, byteOffset: offUv, byteLength: uvBytes.byteLength },
      { buffer: 0, byteOffset: offIdx, byteLength: idxBytes.byteLength },
      { buffer: 0, byteOffset: offImg, byteLength: pngBytes.byteLength },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 4,
        type: 'VEC3',
        min: [0.1, 0.1, 0.5],
        max: [3.9, 1.9, 0.5],
      },
      { bufferView: 1, componentType: 5126, count: 4, type: 'VEC2' },
      { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
    buffers: [{ byteLength: binLen }],
  };

  const jsonRaw = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonLen = pad4(jsonRaw.byteLength);
  const jsonChunk = new Uint8Array(jsonLen);
  jsonChunk.fill(0x20);
  jsonChunk.set(jsonRaw, 0);

  const totalLen = 12 + 8 + jsonLen + 8 + binLen;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonChunk, 20);
  const binHeader = 20 + jsonLen;
  dv.setUint32(binHeader, binLen, true);
  dv.setUint32(binHeader + 4, 0x004e4942, true);
  out.set(bin, binHeader + 8);
  return out;
}

/**
 * Create a 4x2 wall GLB with an embedded 2x1 PNG texture:
 * left half = warm brick red opaque, right half = translucent cyan glass.
 */
export async function createTexturedFixtureGlb(): Promise<Uint8Array> {
  const { encodePngRgba } = await import('./png');
  // 2x1 RGBA: pixel 0 = terracotta/brick red, pixel 1 = translucent glass (#FF00FF sentinel or cyan alpha)
  const rgba = new Uint8Array([152, 92, 66, 255, 168, 224, 236, 128]);
  const png = await encodePngRgba(2, 1, rgba);
  return packTexturedWallGlb(png);
}

/**
 * Create a GLB whose embedded PNG header claims oversized dimensions (4096x4096)
 * so budget rejection is verified BEFORE inflating IDAT.
 */
export async function createOversizedTextureGlb(): Promise<Uint8Array> {
  const fakePng = new Uint8Array(8 + 25 + 12);
  fakePng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const dv = new DataView(fakePng.buffer);
  dv.setUint32(8, 13, false); // IHDR length
  fakePng.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  dv.setUint32(16, 4096, false);
  dv.setUint32(20, 4096, false);
  fakePng[24] = 8; // bitDepth
  fakePng[25] = 6; // RGBA
  // trailing IEND placeholder
  dv.setUint32(33, 0, false);
  fakePng.set([0x49, 0x45, 0x4e, 0x44], 37);
  return packTexturedWallGlb(fakePng);
}
