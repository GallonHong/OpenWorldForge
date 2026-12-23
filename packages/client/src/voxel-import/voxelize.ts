// Conservative triangle-AABB (Akenine-Moller SAT) voxelizer.
// Preserves thin walls, railings, doorways, and eaves; supports cancellation and chunked order.
import type {
  FillMode,
  MeshGeometry,
  Rgba,
  Triangle,
  Vec3,
  VoxelImportBudgets,
  VoxelProgressEvent,
} from './types';
import { DEFAULT_VOXEL_BUDGETS } from './types';
import { sampleTextureRgba } from './png';

function sampleTriangleColor(
  t: Triangle,
  a: Vec3,
  b: Vec3,
  c: Vec3,
  center: Vec3,
  textures: MeshGeometry['textures'],
): Rgba {
  if (
    t.textureIndex === undefined ||
    !t.uvA ||
    !t.uvB ||
    !t.uvC ||
    !textures ||
    t.textureIndex >= textures.length
  ) {
    return t.color;
  }
  const tex = textures[t.textureIndex];
  if (!tex) return t.color;
  // Project voxel center onto triangle plane and compute clamped barycentric weights.
  const v0 = sub(b, a);
  const v1 = sub(c, a);
  const v2 = sub(center, a);
  const d00 = dot(v0, v0);
  const d01 = dot(v0, v1);
  const d11 = dot(v1, v1);
  const d20 = dot(v2, v0);
  const d21 = dot(v2, v1);
  const denom = d00 * d11 - d01 * d01;
  let w1 = 1 / 3;
  let w2 = 1 / 3;
  if (Math.abs(denom) > 1e-12) {
    w1 = Math.max(0, Math.min(1, (d11 * d20 - d01 * d21) / denom));
    w2 = Math.max(0, Math.min(1, (d00 * d21 - d01 * d20) / denom));
    const sum = w1 + w2;
    if (sum > 1) {
      w1 /= sum;
      w2 /= sum;
    }
  }
  const w0 = 1 - w1 - w2;
  const u = w0 * t.uvA[0] + w1 * t.uvB[0] + w2 * t.uvC[0];
  const v = w0 * t.uvA[1] + w1 * t.uvB[1] + w2 * t.uvC[1];
  const s = sampleTextureRgba(tex, u, v);
  return [s[0] * t.color[0], s[1] * t.color[1], s[2] * t.color[2], s[3] * t.color[3]];
}

export interface VoxelCell {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly color: Rgba;
  readonly alphaMode: 'OPAQUE' | 'MASK' | 'BLEND';
  readonly materialName: string;
  readonly filledInterior: boolean;
}

export interface VoxelGridResult {
  readonly width: number;
  readonly height: number;
  readonly length: number;
  readonly cells: readonly VoxelCell[];
  readonly solidCount: number;
  readonly hollowAirCount: number;
  readonly fillApplied: 'surface' | 'solid';
  readonly warnings: readonly string[];
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function axisTest(axis: Vec3, v0: Vec3, v1: Vec3, v2: Vec3, half: number): boolean {
  const p0 = dot(v0, axis);
  const p1 = dot(v1, axis);
  const p2 = dot(v2, axis);
  const r = half * (Math.abs(axis[0]) + Math.abs(axis[1]) + Math.abs(axis[2]));
  const minP = Math.min(p0, p1, p2);
  const maxP = Math.max(p0, p1, p2);
  return !(minP > r + 1e-6 || maxP < -r - 1e-6);
}

/**
 * Conservative triangle-box overlap test (unit cube centered at `center`, half-extent `half`).
 */
export function triangleOverlapsBox(a: Vec3, b: Vec3, c: Vec3, center: Vec3, half = 0.5): boolean {
  const v0 = sub(a, center);
  const v1 = sub(b, center);
  const v2 = sub(c, center);

  // Box-aligned axes
  if (Math.min(v0[0], v1[0], v2[0]) > half + 1e-6 || Math.max(v0[0], v1[0], v2[0]) < -half - 1e-6)
    return false;
  if (Math.min(v0[1], v1[1], v2[1]) > half + 1e-6 || Math.max(v0[1], v1[1], v2[1]) < -half - 1e-6)
    return false;
  if (Math.min(v0[2], v1[2], v2[2]) > half + 1e-6 || Math.max(v0[2], v1[2], v2[2]) < -half - 1e-6)
    return false;

  const e0 = sub(v1, v0);
  const e1 = sub(v2, v1);
  const e2 = sub(v0, v2);

  // Plane test
  const normal = cross(e0, e1);
  const d = -dot(normal, v0);
  const r = half * (Math.abs(normal[0]) + Math.abs(normal[1]) + Math.abs(normal[2]));
  if (Math.abs(d) > r + 1e-6) return false;

  // 9 edge-cross-axis tests
  const unitAxes: readonly Vec3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (const e of [e0, e1, e2]) {
    for (const u of unitAxes) {
      const axis = cross(e, u);
      const lenSq = dot(axis, axis);
      if (lenSq > 1e-12 && !axisTest(axis, v0, v1, v2, half)) {
        return false;
      }
    }
  }
  return true;
}

export function transformPointForImport(
  p: Vec3,
  origin: Vec3,
  scale: number,
  rotationYDeg: number,
  mirrorX: boolean,
  mirrorZ: boolean,
): Vec3 {
  let x = (p[0] - origin[0]) * scale;
  const y = (p[1] - origin[1]) * scale;
  let z = (p[2] - origin[2]) * scale;
  if (mirrorX) x = -x;
  if (mirrorZ) z = -z;
  if (rotationYDeg !== 0) {
    const rad = (rotationYDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rx = x * cos + z * sin;
    const rz = -x * sin + z * cos;
    x = rx;
    z = rz;
  }
  return [x, y, z];
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('体素化已取消');
  }
}

export interface VoxelizeOptions {
  readonly scale?: number;
  readonly rotationYDeg?: number;
  readonly mirrorX?: boolean;
  readonly mirrorZ?: boolean;
  readonly fillMode?: FillMode;
  readonly budgets?: Partial<VoxelImportBudgets>;
  readonly signal?: AbortSignal;
  readonly onProgress?: (event: VoxelProgressEvent) => void;
}

export function voxelizeGeometry(
  geometry: MeshGeometry,
  options: VoxelizeOptions = {},
): {
  readonly grid: VoxelGridResult;
  readonly sourceToVoxelMatrix: readonly number[];
} {
  const scale = options.scale ?? 1;
  const rotationYDeg = options.rotationYDeg ?? 0;
  const mirrorX = Boolean(options.mirrorX);
  const mirrorZ = Boolean(options.mirrorZ);
  const fillMode = options.fillMode ?? 'auto';
  const budgets = { ...DEFAULT_VOXEL_BUDGETS, ...options.budgets };
  const warnings = [...geometry.warnings];

  if (!Number.isFinite(scale) || scale <= 0 || scale > 32) {
    throw new Error(`比例 scale 须在 (0, 32] 之间，收到：${scale}`);
  }

  throwIfAborted(options.signal);

  // Transform triangles to local meter/voxel space and compute exact bounds.
  const srcMin = geometry.boundsMin;
  const transformed: Triangle[] = [];
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;

  for (const t of geometry.triangles) {
    const a = transformPointForImport(t.a, srcMin, scale, rotationYDeg, mirrorX, mirrorZ);
    const b = transformPointForImport(t.b, srcMin, scale, rotationYDeg, mirrorX, mirrorZ);
    const c = transformPointForImport(t.c, srcMin, scale, rotationYDeg, mirrorX, mirrorZ);
    for (const p of [a, b, c]) {
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] > maxZ) maxZ = p[2];
    }
    transformed.push({ ...t, a, b, c });
  }

  // Shift so transformed minimum lands cleanly on [0, 0, 0].
  // Subtract tiny epsilon from max so exact integer box faces (e.g. [0,3]) produce width=3, not 4.
  const eps = 1e-4;
  const width = Math.max(1, Math.ceil(maxX - minX - eps));
  const height = Math.max(1, Math.ceil(maxY - minY - eps));
  const length = Math.max(1, Math.ceil(maxZ - minZ - eps));

  if (
    width > budgets.maxAxisCells ||
    height > budgets.maxAxisCells ||
    length > budgets.maxAxisCells
  ) {
    throw new Error(
      `体素尺寸 ${width}×${height}×${length} 超过单轴预算 ${budgets.maxAxisCells} 格`,
    );
  }
  const totalVolume = width * height * length;
  if (totalVolume > budgets.maxGridCells) {
    throw new Error(`体素总体积 ${totalVolume} 超过预算 ${budgets.maxGridCells} 格`);
  }

  // Accumulate surface triangle hits per voxel deterministically.
  const surface = new Map<
    number,
    { r: number; g: number; b: number; a: number; count: number; blend: boolean; material: string }
  >();
  const indexOf = (x: number, y: number, z: number) => x + z * width + y * width * length;

  const totalTris = transformed.length;
  for (let ti = 0; ti < totalTris; ti++) {
    if ((ti & 63) === 0) {
      throwIfAborted(options.signal);
      options.onProgress?.({ phase: 'voxelize', completed: ti, total: totalTris });
    }
    const t = transformed[ti]!;
    const a: Vec3 = [t.a[0] - minX, t.a[1] - minY, t.a[2] - minZ];
    const b: Vec3 = [t.b[0] - minX, t.b[1] - minY, t.b[2] - minZ];
    const c: Vec3 = [t.c[0] - minX, t.c[1] - minY, t.c[2] - minZ];

    const x0 = Math.max(0, Math.min(width - 1, Math.floor(Math.min(a[0], b[0], c[0]) - 1e-4)));
    const y0 = Math.max(0, Math.min(height - 1, Math.floor(Math.min(a[1], b[1], c[1]) - 1e-4)));
    const z0 = Math.max(0, Math.min(length - 1, Math.floor(Math.min(a[2], b[2], c[2]) - 1e-4)));
    const x1 = Math.max(0, Math.min(width - 1, Math.floor(Math.max(a[0], b[0], c[0]) + 1e-4)));
    const y1 = Math.max(0, Math.min(height - 1, Math.floor(Math.max(a[1], b[1], c[1]) + 1e-4)));
    const z1 = Math.max(0, Math.min(length - 1, Math.floor(Math.max(a[2], b[2], c[2]) + 1e-4)));

    // Avoid over-marking exact integer face boundary with zero thickness into the next empty voxel.
    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const center: Vec3 = [x + 0.5, y + 0.5, z + 0.5];
          if (!triangleOverlapsBox(a, b, c, center, 0.5)) continue;
          const sampled = sampleTriangleColor(t, a, b, c, center, geometry.textures);
          const idx = indexOf(x, y, z);
          const prev = surface.get(idx);
          const isBlend = t.alphaMode === 'BLEND' || sampled[3] < 0.85;
          if (!prev) {
            surface.set(idx, {
              r: sampled[0],
              g: sampled[1],
              b: sampled[2],
              a: sampled[3],
              count: 1,
              blend: isBlend,
              material: t.materialName,
            });
          } else {
            prev.r += sampled[0];
            prev.g += sampled[1];
            prev.b += sampled[2];
            prev.a += sampled[3];
            prev.count += 1;
            prev.blend = prev.blend || isBlend;
          }
        }
      }
    }
  }
  options.onProgress?.({ phase: 'voxelize', completed: totalTris, total: totalTris });

  // Decide surface vs solid interior fill.
  let fillApplied: 'surface' | 'solid' = 'surface';
  if (fillMode === 'solid') {
    fillApplied = 'solid';
    if (!geometry.isClosedMesh) {
      warnings.push('网格存在开放边界，强制实体填充仅对封闭内部空腔生效');
    }
  } else if (fillMode === 'auto') {
    if (geometry.isClosedMesh) {
      fillApplied = 'solid';
    } else {
      fillApplied = 'surface';
      warnings.push('检测到开放网格（open_mesh_kept_hollow），默认保持空心外壳以避免误封门洞/窗洞');
    }
  }

  // Exterior 3D flood fill with 1-cell padded air shell so doors/windows connected to outside stay hollow.
  const interiorCells = new Set<number>();
  if (fillApplied === 'solid' && totalVolume > 0) {
    throwIfAborted(options.signal);
    const pw = width + 2;
    const ph = height + 2;
    const pl = length + 2;
    const pIdx = (px: number, py: number, pz: number) => px + pz * pw + py * pw * pl;
    const visited = new Uint8Array(pw * ph * pl);
    const queue = new Int32Array(pw * ph * pl);
    let head = 0;
    let tail = 0;
    visited[0] = 1;
    queue[tail++] = 0;

    while (head < tail) {
      if ((head & 1023) === 0) throwIfAborted(options.signal);
      const cur = queue[head++]!;
      const py = Math.floor(cur / (pw * pl));
      const rem = cur - py * pw * pl;
      const pz = Math.floor(rem / pw);
      const px = rem - pz * pw;
      const dirs = [
        [1, 0, 0],
        [-1, 0, 0],
        [0, 1, 0],
        [0, -1, 0],
        [0, 0, 1],
        [0, 0, -1],
      ];
      for (const [dx, dy, dz] of dirs) {
        const nx = px + dx!;
        const ny = py + dy!;
        const nz = pz + dz!;
        if (nx < 0 || nx >= pw || ny < 0 || ny >= ph || nz < 0 || nz >= pl) continue;
        const ni = pIdx(nx, ny, nz);
        if (visited[ni]) continue;
        const gx = nx - 1;
        const gy = ny - 1;
        const gz = nz - 1;
        if (gx >= 0 && gx < width && gy >= 0 && gy < height && gz >= 0 && gz < length) {
          if (surface.has(indexOf(gx, gy, gz))) continue;
        }
        visited[ni] = 1;
        queue[tail++] = ni;
      }
    }

    // Pick deterministic dominant surface color for enclosed interior fill.
    let fillColor: Rgba = [0.5, 0.5, 0.5, 1];
    const first = surface.values().next().value;
    if (first) {
      fillColor = [first.r / first.count, first.g / first.count, first.b / first.count, 1];
    }
    for (let y = 0; y < height; y++) {
      for (let z = 0; z < length; z++) {
        for (let x = 0; x < width; x++) {
          const gi = indexOf(x, y, z);
          if (!surface.has(gi) && !visited[pIdx(x + 1, y + 1, z + 1)]) {
            interiorCells.add(gi);
            surface.set(gi, {
              r: fillColor[0],
              g: fillColor[1],
              b: fillColor[2],
              a: 1,
              count: 1,
              blend: false,
              material: '__interior_fill__',
            });
          }
        }
      }
    }
  }

  // Emit cells in canonical deterministic (y, z, x) order.
  const cells: VoxelCell[] = [];
  for (let y = 0; y < height; y++) {
    for (let z = 0; z < length; z++) {
      for (let x = 0; x < width; x++) {
        const gi = indexOf(x, y, z);
        const s = surface.get(gi);
        if (!s) continue;
        cells.push({
          x,
          y,
          z,
          color: [s.r / s.count, s.g / s.count, s.b / s.count, s.a / s.count],
          alphaMode: s.blend ? 'BLEND' : 'OPAQUE',
          materialName: s.material,
          filledInterior: interiorCells.has(gi),
        });
      }
    }
  }

  const rad = (rotationYDeg * Math.PI) / 180;
  const sx = mirrorX ? -scale : scale;
  const sz = mirrorZ ? -scale : scale;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const sourceToVoxelMatrix = [
    sx * cos,
    0,
    -sx * sin,
    0,
    0,
    scale,
    0,
    0,
    sz * sin,
    0,
    sz * cos,
    0,
    -(srcMin[0] * sx * cos + srcMin[2] * sz * sin) - minX,
    -srcMin[1] * scale - minY,
    -(-srcMin[0] * sx * sin + srcMin[2] * sz * cos) - minZ,
    1,
  ].map((n) => Number(n.toFixed(6)));

  return {
    grid: {
      width,
      height,
      length,
      cells,
      solidCount: cells.length,
      hollowAirCount: totalVolume - cells.length,
      fillApplied,
      warnings,
    },
    sourceToVoxelMatrix,
  };
}
