// Self-contained GLB (glTF 2.0 binary) and OBJ parsers with strict safety & budget checks.
// Strictly forbids external URIs, network fetches, and path traversal.
import type {
  DecodedTextureRef,
  MaterialInfo,
  MeshGeometry,
  Rgba,
  Triangle,
  Vec3,
  VoxelImportBudgets,
} from './types';
import { DEFAULT_VOXEL_BUDGETS } from './types';
import { decodePngRgba } from './png';

const GLB_MAGIC = 0x46546c67; // "glTF"
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"

type Mat4 = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

const IDENTITY_MAT4: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function mulMat4(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        sum += a[k * 4 + row]! * b[col * 4 + k]!;
      }
      out[col * 4 + row] = sum;
    }
  }
  return out as Mat4;
}

function det3(m: Mat4): number {
  const a00 = m[0],
    a01 = m[4],
    a02 = m[8];
  const a10 = m[1],
    a11 = m[5],
    a12 = m[9];
  const a20 = m[2],
    a21 = m[6],
    a22 = m[10];
  return (
    a00 * (a11 * a22 - a12 * a21) - a01 * (a10 * a22 - a12 * a20) + a02 * (a10 * a21 - a11 * a20)
  );
}

function composeTrs(
  translation: readonly number[] = [0, 0, 0],
  rotation: readonly number[] = [0, 0, 0, 1],
  scale: readonly number[] = [1, 1, 1],
): Mat4 {
  const [x, y, z, w] = [rotation[0] ?? 0, rotation[1] ?? 0, rotation[2] ?? 0, rotation[3] ?? 1];
  const [sx, sy, sz] = [scale[0] ?? 1, scale[1] ?? 1, scale[2] ?? 1];
  const x2 = x + x,
    y2 = y + y,
    z2 = z + z;
  const xx = x * x2,
    xy = x * y2,
    xz = x * z2;
  const yy = y * y2,
    yz = y * z2,
    zz = z * z2;
  const wx = w * x2,
    wy = w * y2,
    wz = w * z2;
  return [
    (1 - (yy + zz)) * sx,
    (xy + wz) * sx,
    (xz - wy) * sx,
    0,
    (xy - wz) * sy,
    (1 - (xx + zz)) * sy,
    (yz + wx) * sy,
    0,
    (xz + wy) * sz,
    (yz - wx) * sz,
    (1 - (xx + yy)) * sz,
    0,
    translation[0] ?? 0,
    translation[1] ?? 0,
    translation[2] ?? 0,
    1,
  ];
}

function transformPoint(m: Mat4, p: Vec3): Vec3 {
  const x = p[0],
    y = p[1],
    z = p[2];
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function assertSafeUri(uri: unknown, label: string): void {
  if (typeof uri !== 'string') return;
  if (uri.startsWith('data:')) return; // Embedded base64 data URI stays offline.
  throw new Error(`禁止加载外部资源 ${label}：${uri}`);
}

function triangleAreaSq(a: Vec3, b: Vec3, c: Vec3): number {
  const abx = b[0] - a[0],
    aby = b[1] - a[1],
    abz = b[2] - a[2];
  const acx = c[0] - a[0],
    acy = c[1] - a[1],
    acz = c[2] - a[2];
  const cx = aby * acz - abz * acy;
  const cy = abz * acx - abx * acz;
  const cz = abx * acy - aby * acx;
  return cx * cx + cy * cy + cz * cz;
}

function isFiniteVec3(v: Vec3): boolean {
  return Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

function quantizeEdgeKey(p: Vec3): string {
  return `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)},${Math.round(p[2] * 1000)}`;
}

function finalizeGeometry(
  format: 'glb' | 'obj',
  sourceName: string,
  triangles: Triangle[],
  vertexCount: number,
  materialCount: number,
  degenerateSkipped: number,
  hasMirroredTransform: boolean,
  warnings: string[],
): MeshGeometry {
  if (triangles.length === 0) {
    throw new Error('模型不包含任何有效非退化三角形');
  }
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  const edgeCounts = new Map<string, number>();

  for (const t of triangles) {
    for (const p of [t.a, t.b, t.c]) {
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] > maxZ) maxZ = p[2];
    }
    const keys = [quantizeEdgeKey(t.a), quantizeEdgeKey(t.b), quantizeEdgeKey(t.c)];
    for (let i = 0; i < 3; i++) {
      const k1 = keys[i]!;
      const k2 = keys[(i + 1) % 3]!;
      const ek = k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
      edgeCounts.set(ek, (edgeCounts.get(ek) ?? 0) + 1);
    }
  }

  let boundaryEdgeCount = 0;
  for (const c of edgeCounts.values()) {
    if (c === 1) boundaryEdgeCount += 1;
  }
  const isClosedMesh = boundaryEdgeCount === 0 && triangles.length >= 4;
  if (degenerateSkipped > 0) {
    warnings.push(`已跳过 ${degenerateSkipped} 个退化或非有限三角形`);
  }
  if (hasMirroredTransform) {
    warnings.push('检测到负行列式镜像节点变换，已自动保留几何坐标');
  }

  return {
    format,
    sourceName,
    triangles,
    vertexCount,
    materialCount,
    degenerateSkipped,
    hasMirroredTransform,
    boundsMin: [minX, minY, minZ],
    boundsMax: [maxX, maxY, maxZ],
    isClosedMesh,
    boundaryEdgeCount,
    warnings,
  };
}

interface GltfImage {
  uri?: string;
  mimeType?: string;
  bufferView?: number;
}

interface GltfTexture {
  source?: number;
}

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4';
}

interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

interface GltfJson {
  asset?: { version?: string };
  buffers?: { uri?: string; byteLength: number }[];
  images?: GltfImage[];
  textures?: GltfTexture[];
  bufferViews?: GltfBufferView[];
  accessors?: GltfAccessor[];
  materials?: {
    name?: string;
    alphaMode?: 'OPAQUE' | 'MASK' | 'BLEND';
    pbrMetallicRoughness?: {
      baseColorFactor?: number[];
      baseColorTexture?: { index: number };
    };
  }[];
  meshes?: {
    primitives?: {
      attributes?: { POSITION?: number; COLOR_0?: number; TEXCOORD_0?: number };
      indices?: number;
      material?: number;
      mode?: number;
    }[];
  }[];
  nodes?: {
    mesh?: number;
    children?: number[];
    matrix?: number[];
    translation?: number[];
    rotation?: number[];
    scale?: number[];
  }[];
  scenes?: { nodes?: number[] }[];
  scene?: number;
}

function componentSize(componentType: number): number {
  switch (componentType) {
    case 5121: // UNSIGNED_BYTE
    case 5120:
      return 1;
    case 5123: // UNSIGNED_SHORT
    case 5122:
      return 2;
    case 5125: // UNSIGNED_INT
    case 5126: // FLOAT
      return 4;
    default:
      throw new Error(`不支持的 glTF componentType：${componentType}`);
  }
}

function typeWidth(type: GltfAccessor['type']): number {
  switch (type) {
    case 'SCALAR':
      return 1;
    case 'VEC2':
      return 2;
    case 'VEC3':
      return 3;
    case 'VEC4':
      return 4;
    default:
      throw new Error(`不支持的 glTF accessor type：${String(type)}`);
  }
}

function readAccessorValues(json: GltfJson, bin: Uint8Array, accessorIdx: number): number[] {
  const accessor = json.accessors?.[accessorIdx];
  if (!accessor || accessor.bufferView === undefined) {
    throw new Error(`glTF accessor ${accessorIdx} 缺失或不支持稀疏引用`);
  }
  const bv = json.bufferViews?.[accessor.bufferView];
  if (!bv || bv.buffer !== 0) {
    throw new Error(`glTF bufferView ${accessor.bufferView} 无效或引用外部缓冲区`);
  }
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const compBytes = componentSize(accessor.componentType);
  const width = typeWidth(accessor.type);
  const baseOffset = (bv.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const stride = bv.byteStride ?? compBytes * width;
  if (accessor.count < 0 || baseOffset < 0) {
    throw new Error(`glTF accessor ${accessorIdx} 偏移非法`);
  }
  const endOffset =
    accessor.count === 0
      ? baseOffset
      : baseOffset + (accessor.count - 1) * stride + compBytes * width;
  if (endOffset > bin.byteLength) {
    throw new Error(`glTF accessor ${accessorIdx} 超出 BIN 块边界（文件可能已截断）`);
  }

  const out = new Array<number>(accessor.count * width);
  for (let i = 0; i < accessor.count; i++) {
    const row = baseOffset + i * stride;
    for (let c = 0; c < width; c++) {
      const off = row + c * compBytes;
      let val: number;
      if (accessor.componentType === 5126) val = view.getFloat32(off, true);
      else if (accessor.componentType === 5125) val = view.getUint32(off, true);
      else if (accessor.componentType === 5123) val = view.getUint16(off, true);
      else if (accessor.componentType === 5121) val = view.getUint8(off);
      else if (accessor.componentType === 5122) val = view.getInt16(off, true);
      else val = view.getInt8(off);
      out[i * width + c] = val;
    }
  }
  return out;
}

function decodeDataUriBytes(uri: string, maxBytes: number): { mime: string; bytes: Uint8Array } {
  const m = /^data:([^;,]+)?;base64,([A-Za-z0-9+/=\s]+)$/.exec(uri);
  if (!m) {
    throw new Error(`不支持的 data URI 格式：${uri.slice(0, 48)}`);
  }
  const mime = (m[1] ?? 'application/octet-stream').toLowerCase();
  const b64 = m[2]!.replace(/\s+/g, '');
  const estimated = Math.floor((b64.length * 3) / 4);
  if (estimated > maxBytes) {
    throw new Error(`内嵌 base64 贴图估算大小 ${estimated} 字节超过预算 ${maxBytes}`);
  }
  const binStr = globalThis.atob(b64);
  const out = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) out[i] = binStr.charCodeAt(i);
  if (out.byteLength > maxBytes) {
    throw new Error(`内嵌贴图大小 ${out.byteLength} 字节超过预算 ${maxBytes}`);
  }
  return { mime, bytes: out };
}

function readGlbChunks(
  bytes: Uint8Array,
  budgets: VoxelImportBudgets,
): { json: GltfJson; binBytes: Uint8Array } {
  if (bytes.byteLength === 0 || bytes.byteLength > budgets.maxFileBytes) {
    throw new Error(`GLB 文件大小无效（须在 1..${budgets.maxFileBytes} 字节之间）`);
  }
  if (bytes.byteLength < 12) {
    throw new Error('GLB 头部截断（不足 12 字节）');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) {
    throw new Error('不是有效的 GLB 文件（魔数不匹配）');
  }
  const version = view.getUint32(4, true);
  if (version !== GLB_VERSION) {
    throw new Error(`不支持的 GLB 版本：${version}（仅支持 glTF 2.0）`);
  }
  const declaredLen = view.getUint32(8, true);
  if (declaredLen !== bytes.byteLength) {
    throw new Error(`GLB 长度不匹配（声明 ${declaredLen}，实际 ${bytes.byteLength}）`);
  }

  let jsonBytes: Uint8Array | null = null;
  let binBytes: Uint8Array = new Uint8Array(0);
  let pos = 12;
  while (pos < bytes.byteLength) {
    if (pos + 8 > bytes.byteLength) {
      throw new Error('GLB chunk 头部截断');
    }
    const chunkLen = view.getUint32(pos, true);
    const chunkType = view.getUint32(pos + 4, true);
    pos += 8;
    if (pos + chunkLen > bytes.byteLength) {
      throw new Error('GLB chunk 内容截断');
    }
    const slice = bytes.subarray(pos, pos + chunkLen);
    if (chunkType === CHUNK_JSON) jsonBytes = slice;
    else if (chunkType === CHUNK_BIN) binBytes = slice;
    pos += chunkLen;
  }
  if (!jsonBytes) {
    throw new Error('GLB 缺少 JSON chunk');
  }

  let json: GltfJson;
  try {
    json = JSON.parse(new TextDecoder().decode(jsonBytes)) as GltfJson;
  } catch (err) {
    throw new Error(`GLB JSON 解析失败：${err instanceof Error ? err.message : String(err)}`);
  }

  // Strictly forbid external resource URIs.
  for (const b of json.buffers ?? []) {
    if (b.uri !== undefined) assertSafeUri(b.uri, 'buffer');
  }
  for (const img of json.images ?? []) {
    if (img.uri !== undefined) assertSafeUri(img.uri, 'image');
  }
  return { json, binBytes };
}

/**
 * Decode embedded PNG images referenced by a GLB's `textures`/`images` array.
 * Rejects oversized buffers or pixel counts BEFORE inflating.
 */
export async function decodeGlbTextures(
  bytes: Uint8Array,
  budgetOverrides?: Partial<VoxelImportBudgets>,
): Promise<{
  readonly textures: readonly (DecodedTextureRef | null)[];
  readonly warnings: readonly string[];
}> {
  const budgets = { ...DEFAULT_VOXEL_BUDGETS, ...budgetOverrides };
  const { json, binBytes } = readGlbChunks(bytes, budgets);
  const warnings: string[] = [];
  const textures: (DecodedTextureRef | null)[] = [];
  const decodedImages = new Map<number, DecodedTextureRef | null>();

  for (let ti = 0; ti < (json.textures?.length ?? 0); ti++) {
    const tex = json.textures![ti]!;
    const imgIdx = tex.source;
    if (imgIdx === undefined) {
      textures.push(null);
      continue;
    }
    if (decodedImages.has(imgIdx)) {
      textures.push(decodedImages.get(imgIdx) ?? null);
      continue;
    }
    const img = json.images?.[imgIdx];
    if (!img) {
      warnings.push(`glTF texture[${ti}] 引用缺失的 image[${imgIdx}]`);
      decodedImages.set(imgIdx, null);
      textures.push(null);
      continue;
    }
    let raw: Uint8Array | null = null;
    let mime = (img.mimeType ?? '').toLowerCase();
    if (img.bufferView !== undefined) {
      const bv = json.bufferViews?.[img.bufferView];
      if (!bv || bv.buffer !== 0) {
        throw new Error(`glTF image[${imgIdx}] bufferView 无效或引用外部缓冲区`);
      }
      if (bv.byteLength > budgets.maxTextureBytes) {
        throw new Error(
          `内嵌贴图 ${imgIdx} 大小 ${bv.byteLength} 字节超过预算 ${budgets.maxTextureBytes}`,
        );
      }
      const start = bv.byteOffset ?? 0;
      if (start < 0 || start + bv.byteLength > binBytes.byteLength) {
        throw new Error(`glTF image[${imgIdx}] 超出 BIN 块边界`);
      }
      raw = binBytes.subarray(start, start + bv.byteLength);
    } else if (img.uri !== undefined) {
      const decoded = decodeDataUriBytes(img.uri, budgets.maxTextureBytes);
      mime = decoded.mime;
      raw = decoded.bytes;
    }

    if (!raw) {
      decodedImages.set(imgIdx, null);
      textures.push(null);
      continue;
    }

    const looksPng =
      raw.byteLength >= 8 &&
      raw[0] === 0x89 &&
      raw[1] === 0x50 &&
      raw[2] === 0x4e &&
      raw[3] === 0x47;
    if (mime !== 'image/png' && !looksPng) {
      warnings.push(
        `unsupported_image_mime: 内嵌贴图[${imgIdx}] 格式 ${mime || 'unknown'} 暂不支持（当前仅解码 PNG），回退为 baseColorFactor`,
      );
      decodedImages.set(imgIdx, null);
      textures.push(null);
      continue;
    }

    const decoded = await decodePngRgba(raw, {
      maxBytes: budgets.maxTextureBytes,
      maxPixels: budgets.maxTexturePixels,
    });
    decodedImages.set(imgIdx, decoded);
    textures.push(decoded);
  }
  return { textures, warnings };
}

function readUvAccessor(json: GltfJson, bin: Uint8Array, accessorIdx: number): number[] {
  const accessor = json.accessors?.[accessorIdx];
  const raw = readAccessorValues(json, bin, accessorIdx);
  if (!accessor || accessor.type !== 'VEC2') {
    throw new Error(`glTF TEXCOORD_0 accessor ${accessorIdx} 须为 VEC2`);
  }
  if (accessor.componentType === 5121) return raw.map((v) => v / 255);
  if (accessor.componentType === 5123) return raw.map((v) => v / 65535);
  return raw;
}

/**
 * Parse a self-contained GLB (glTF 2.0 binary) without external fetches or scripts.
 */
export function parseGlb(
  bytes: Uint8Array,
  sourceName = 'model.glb',
  budgetOverrides?: Partial<VoxelImportBudgets>,
): MeshGeometry {
  const budgets = { ...DEFAULT_VOXEL_BUDGETS, ...budgetOverrides };
  const { json, binBytes } = readGlbChunks(bytes, budgets);

  const materials = json.materials ?? [];
  if (materials.length > budgets.maxMaterials) {
    throw new Error(`材质数量 ${materials.length} 超过预算 ${budgets.maxMaterials}`);
  }

  const warnings: string[] = [];
  const triangles: Triangle[] = [];
  let vertexCount = 0;
  let degenerateSkipped = 0;
  let hasMirroredTransform = false;

  const visitNode = (nodeIdx: number, parentMat: Mat4, depth: number) => {
    if (depth > 32) throw new Error('glTF 场景节点嵌套过深');
    const node = json.nodes?.[nodeIdx];
    if (!node) throw new Error(`glTF 节点索引越界：${nodeIdx}`);
    const localMat: Mat4 =
      Array.isArray(node.matrix) && node.matrix.length === 16
        ? (node.matrix as Mat4)
        : composeTrs(node.translation, node.rotation, node.scale);
    const worldMat = mulMat4(parentMat, localMat);
    if (det3(worldMat) < 0) hasMirroredTransform = true;

    if (node.mesh !== undefined) {
      const mesh = json.meshes?.[node.mesh];
      if (!mesh) throw new Error(`glTF mesh 索引越界：${node.mesh}`);
      for (const prim of mesh.primitives ?? []) {
        if (prim.mode !== undefined && prim.mode !== 4) {
          warnings.push(`跳过非三角形图元（mode=${prim.mode}）`);
          continue;
        }
        const posIdx = prim.attributes?.POSITION;
        if (posIdx === undefined) {
          warnings.push('跳过缺少 POSITION 的图元');
          continue;
        }
        const positions = readAccessorValues(json, binBytes, posIdx);
        const vertLen = positions.length / 3;
        vertexCount += vertLen;
        if (vertexCount > budgets.maxVertices) {
          throw new Error(`顶点数量 ${vertexCount} 超过预算 ${budgets.maxVertices}`);
        }

        const colors =
          prim.attributes?.COLOR_0 !== undefined
            ? readAccessorValues(json, binBytes, prim.attributes.COLOR_0)
            : null;
        const colorWidth =
          prim.attributes?.COLOR_0 !== undefined
            ? typeWidth(json.accessors![prim.attributes.COLOR_0]!.type)
            : 0;
        const uvs =
          prim.attributes?.TEXCOORD_0 !== undefined
            ? readUvAccessor(json, binBytes, prim.attributes.TEXCOORD_0)
            : null;

        const mat = prim.material !== undefined ? materials[prim.material] : undefined;
        const base = mat?.pbrMetallicRoughness?.baseColorFactor ?? [0.72, 0.72, 0.72, 1];
        const baseRgba: Rgba = [base[0] ?? 0.72, base[1] ?? 0.72, base[2] ?? 0.72, base[3] ?? 1];
        const alphaMode = mat?.alphaMode ?? 'OPAQUE';
        const materialName = mat?.name ?? 'default';
        const textureIndex = mat?.pbrMetallicRoughness?.baseColorTexture?.index;

        const indices =
          prim.indices !== undefined
            ? readAccessorValues(json, binBytes, prim.indices)
            : Array.from({ length: vertLen }, (_, i) => i);
        if (indices.length % 3 !== 0) {
          throw new Error(`glTF 索引数量 ${indices.length} 不是 3 的倍数`);
        }

        const getPt = (vi: number): Vec3 => {
          if (vi < 0 || vi >= vertLen) {
            throw new Error(`glTF 顶点索引越界：${vi} >= ${vertLen}`);
          }
          return transformPoint(worldMat, [
            positions[vi * 3]!,
            positions[vi * 3 + 1]!,
            positions[vi * 3 + 2]!,
          ]);
        };

        const getUv = (vi: number): readonly [number, number] | undefined => {
          if (!uvs || vi * 2 + 1 >= uvs.length) return undefined;
          return [uvs[vi * 2]!, uvs[vi * 2 + 1]!];
        };

        const getColor = (i0: number, i1: number, i2: number): Rgba => {
          if (!colors || colorWidth < 3) return baseRgba;
          const r =
            ((colors[i0 * colorWidth]! + colors[i1 * colorWidth]! + colors[i2 * colorWidth]!) / 3) *
            baseRgba[0];
          const g =
            ((colors[i0 * colorWidth + 1]! +
              colors[i1 * colorWidth + 1]! +
              colors[i2 * colorWidth + 1]!) /
              3) *
            baseRgba[1];
          const b =
            ((colors[i0 * colorWidth + 2]! +
              colors[i1 * colorWidth + 2]! +
              colors[i2 * colorWidth + 2]!) /
              3) *
            baseRgba[2];
          const a =
            colorWidth >= 4
              ? ((colors[i0 * colorWidth + 3]! +
                  colors[i1 * colorWidth + 3]! +
                  colors[i2 * colorWidth + 3]!) /
                  3) *
                baseRgba[3]
              : baseRgba[3];
          return [r, g, b, a];
        };

        for (let k = 0; k < indices.length; k += 3) {
          if (triangles.length >= budgets.maxTriangles) {
            throw new Error(`三角形数量超过预算 ${budgets.maxTriangles}`);
          }
          const i0 = indices[k]!;
          const i1 = indices[k + 1]!;
          const i2 = indices[k + 2]!;
          const a = getPt(i0);
          const b = getPt(i1);
          const c = getPt(i2);
          if (
            !isFiniteVec3(a) ||
            !isFiniteVec3(b) ||
            !isFiniteVec3(c) ||
            triangleAreaSq(a, b, c) <= 1e-12
          ) {
            degenerateSkipped += 1;
            continue;
          }
          const uvA = getUv(i0);
          const uvB = getUv(i1);
          const uvC = getUv(i2);
          triangles.push({
            a,
            b,
            c,
            color: getColor(i0, i1, i2),
            alphaMode,
            materialName,
            ...(textureIndex !== undefined && uvA && uvB && uvC
              ? { textureIndex, uvA, uvB, uvC }
              : {}),
          });
        }
      }
    }

    for (const childIdx of node.children ?? []) {
      visitNode(childIdx, worldMat, depth + 1);
    }
  };

  const sceneIdx = json.scene ?? 0;
  const rootNodes = json.scenes?.[sceneIdx]?.nodes ?? json.nodes?.map((_, i) => i) ?? [];
  for (const rIdx of rootNodes) {
    visitNode(rIdx, IDENTITY_MAT4, 0);
  }

  return finalizeGeometry(
    'glb',
    sourceName,
    triangles,
    vertexCount,
    materials.length,
    degenerateSkipped,
    hasMirroredTransform,
    warnings,
  );
}

/**
 * Parse a self-contained GLB and decode its embedded PNG baseColor textures.
 */
export async function parseGlbWithTextures(
  bytes: Uint8Array,
  sourceName = 'model.glb',
  budgetOverrides?: Partial<VoxelImportBudgets>,
): Promise<MeshGeometry> {
  const geometry = parseGlb(bytes, sourceName, budgetOverrides);
  const { textures, warnings } = await decodeGlbTextures(bytes, budgetOverrides);
  const denseTextures = textures.filter((t): t is DecodedTextureRef => t !== null);
  if (denseTextures.length === 0 && warnings.length === 0) return geometry;
  const aligned: DecodedTextureRef[] = textures.map(
    (t) => t ?? { width: 1, height: 1, rgba: new Uint8Array([255, 255, 255, 255]) },
  );
  return {
    ...geometry,
    warnings: [...geometry.warnings, ...warnings],
    textures: aligned,
  };
}

/**
 * Parse a self-contained Wavefront OBJ text without external mtllib fetches.
 */
export function parseObj(
  text: string,
  sourceName = 'model.obj',
  inlineMaterials: Readonly<Record<string, Partial<MaterialInfo>>> = {},
  budgetOverrides?: Partial<VoxelImportBudgets>,
): MeshGeometry {
  const budgets = { ...DEFAULT_VOXEL_BUDGETS, ...budgetOverrides };
  const byteLen = new TextEncoder().encode(text).byteLength;
  if (byteLen === 0 || byteLen > budgets.maxFileBytes) {
    throw new Error(`OBJ 文件大小无效（须在 1..${budgets.maxFileBytes} 字节之间）`);
  }

  const vertices: Vec3[] = [];
  const triangles: Triangle[] = [];
  const warnings: string[] = [];
  const usedMaterials = new Set<string>(['default']);
  let currentMaterial = 'default';
  let degenerateSkipped = 0;

  const lines = text.split(/\r?\n/);
  for (let lineNo = 0; lineNo < lines.length; lineNo++) {
    const trimmed = lines[lineNo]!.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const parts = trimmed.split(/\s+/);
    const tag = parts[0];

    if (tag === 'mtllib') {
      const ref = parts.slice(1).join(' ');
      if (/^(?:https?:|file:)/i.test(ref) || ref.includes('..') || /^[\\/]/.test(ref)) {
        throw new Error(`禁止加载越界或外部 mtllib：${ref}`);
      }
      warnings.push(`已忽略外部材质库引用 mtllib ${ref}（离线模式仅使用内联材质或默认灰）`);
      continue;
    }

    if (tag === 'usemtl') {
      currentMaterial = parts.slice(1).join(' ') || 'default';
      usedMaterials.add(currentMaterial);
      if (usedMaterials.size > budgets.maxMaterials) {
        throw new Error(`OBJ 材质数量超过预算 ${budgets.maxMaterials}`);
      }
      continue;
    }

    if (tag === 'v') {
      if (parts.length < 4) throw new Error(`OBJ 第 ${lineNo + 1} 行顶点坐标不完整`);
      const x = Number(parts[1]);
      const y = Number(parts[2]);
      const z = Number(parts[3]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw new Error(`OBJ 第 ${lineNo + 1} 行包含非有限顶点坐标`);
      }
      vertices.push([x, y, z]);
      if (vertices.length > budgets.maxVertices) {
        throw new Error(`顶点数量超过预算 ${budgets.maxVertices}`);
      }
      continue;
    }

    if (tag === 'f') {
      if (parts.length < 4) throw new Error(`OBJ 第 ${lineNo + 1} 行面少于 3 个顶点`);
      const faceIdx: number[] = [];
      for (let i = 1; i < parts.length; i++) {
        const raw = parts[i]!.split('/')[0]!;
        const idx = Number.parseInt(raw, 10);
        if (!Number.isInteger(idx) || idx === 0) {
          throw new Error(`OBJ 第 ${lineNo + 1} 行索引非法：${raw}`);
        }
        const resolved = idx > 0 ? idx - 1 : vertices.length + idx;
        if (resolved < 0 || resolved >= vertices.length) {
          throw new Error(`OBJ 第 ${lineNo + 1} 行顶点索引越界：${idx}`);
        }
        faceIdx.push(resolved);
      }
      const mat = inlineMaterials[currentMaterial];
      const color: Rgba = mat?.baseColor ?? [0.68, 0.68, 0.68, 1];
      const alphaMode = mat?.alphaMode ?? 'OPAQUE';
      for (let i = 1; i + 1 < faceIdx.length; i++) {
        if (triangles.length >= budgets.maxTriangles) {
          throw new Error(`三角形数量超过预算 ${budgets.maxTriangles}`);
        }
        const a = vertices[faceIdx[0]!]!;
        const b = vertices[faceIdx[i]!]!;
        const c = vertices[faceIdx[i + 1]!]!;
        if (triangleAreaSq(a, b, c) <= 1e-12) {
          degenerateSkipped += 1;
          continue;
        }
        triangles.push({ a, b, c, color, alphaMode, materialName: currentMaterial });
      }
    }
  }

  return finalizeGeometry(
    'obj',
    sourceName,
    triangles,
    vertices.length,
    usedMaterials.size,
    degenerateSkipped,
    false,
    warnings,
  );
}
