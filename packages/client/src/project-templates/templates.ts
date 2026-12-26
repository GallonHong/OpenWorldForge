// Three built-in project templates, validation, workplane ray-picking, and empty-scene session.
import type {
  PickTargetResult,
  Point3,
  ProjectCreateIntent,
  ProjectTemplateId,
  ProjectTemplatePreset,
  ProjectValidationResult,
  Ray3,
  SavedEmptyProjectArchive,
  WorkplaneGridMeta,
  WritableBounds,
} from './types';

export const MAX_PROJECT_VOLUME = 4_194_304;
export const MAX_PROJECT_AXIS = 512;
export const MAX_SURFACE_PAGES = 640;
export const MAX_SURFACE_CELLS = 2_097_152;
export const PROJECT_VERSIONS = { java: '1.20.1', bedrock: '1.20.0' } as const;
export const I32_MIN = -2_147_483_648;
export const I32_MAX = 2_147_483_647;
const I32_MIN_BIG = BigInt(I32_MIN);
const I32_MAX_BIG = BigInt(I32_MAX);
const AXES = ['X', 'Y', 'Z'] as const;

function floorDiv16(n: bigint): bigint {
  return n >= 0n ? n / 16n : -((-n + 15n) / 16n);
}

export const PROJECT_TEMPLATES: Readonly<Record<ProjectTemplateId, ProjectTemplatePreset>> =
  Object.freeze({
    blank_world: {
      id: 'blank_world',
      name: '空白世界',
      description: '零方块起步，仅启用辅助工作平面定位第一格。',
      defaultSize: [32, 16, 32],
      defaultOrigin: [-16, 60, -16],
      defaultPlaneY: 64,
      defaultSurfaceBlock: null,
    },
    superflat: {
      id: 'superflat',
      name: '超平坦',
      description: '预铺可编辑的地表，自选材质和厚度。',
      defaultSize: [64, 32, 64],
      defaultOrigin: [-32, 60, -32],
      defaultPlaneY: 64,
      defaultSurfaceBlock: 'minecraft:grass_block',
    },
    building_workbench: {
      id: 'building_workbench',
      name: '建筑工作台',
      description: '为单体建筑划出边界，可选地基。',
      defaultSize: [32, 32, 32],
      defaultOrigin: [-16, 60, -16],
      defaultPlaneY: 64,
      defaultSurfaceBlock: 'minecraft:stone_bricks',
    },
  });

export function validateProjectCreate(
  intent: ProjectCreateIntent,
  existingNames: ReadonlySet<string> = new Set(),
): ProjectValidationResult {
  const issues: string[] = [];
  const fields = new Set<string>();
  function issue(field: string, message: string) {
    fields.add(field);
    issues.push(message);
  }
  const invalid = () => ({
    ok: false,
    writableBounds: null,
    estimatedCells: 0,
    estimatedPages: 0,
    surfaceCells: 0,
    surfacePages: 0,
    issues,
    invalidFields: [...fields],
  });
  const name = intent.displayName;
  if (!name.trim()) issue('displayName', '工程名称不能为空');
  else if (name !== name.trim() || name.endsWith('.') || [...name].length > 64)
    issue('displayName', '工程名称最多 64 个字符，首尾不能有空白，末尾不能有句点');
  else if (
    /[<>:"/\\|?*]/.test(name) ||
    /\p{Cc}/u.test(name) ||
    /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])\s*(?:\.|$)/i.test(name)
  )
    issue('displayName', '工程名称包含 Windows 禁用字符或保留名称');
  else if (existingNames.has(name)) issue('displayName', `已存在同名工程：${name}`);
  if (!PROJECT_VERSIONS[intent.platform] || PROJECT_VERSIONS[intent.platform] !== intent.version)
    issue('platform', '平台与版本不匹配');
  if (!Object.hasOwn(PROJECT_TEMPLATES, intent.templateId)) issue('templateId', '未知工程模板');
  if (intent.templateId === 'superflat' && !intent.surfaceBlock)
    issue('surfaceBlock', '超平坦需要地表方块');
  if (intent.templateId === 'blank_world' && intent.surfaceBlock !== null)
    issue('surfaceBlock', '空白世界不能预铺地表');
  const depth = intent.surfaceThickness ?? (intent.surfaceBlock ? 1 : 0);
  if (
    !Number.isSafeInteger(depth) ||
    depth > MAX_PROJECT_AXIS ||
    (intent.surfaceBlock ? depth < 1 : depth !== 0)
  )
    issue(
      'surfaceThickness',
      intent.surfaceBlock ? '地表厚度须为 1 到 512 之间的整数' : '无地表时厚度必须为 0',
    );
  for (let axis = 0; axis < 3; axis++) {
    const label = AXES[axis]!;
    const o = intent.origin[axis]!;
    const s = intent.size[axis]!;
    if (!Number.isSafeInteger(o) || o < I32_MIN || o > I32_MAX) {
      issue(
        'origin.' + label,
        `最小角 ${label}（origin.${label}）须为 ${I32_MIN} 到 ${I32_MAX} 之间的整数`,
      );
    }
    if (!Number.isSafeInteger(s) || s < 1 || s > MAX_PROJECT_AXIS) {
      issue('size.' + label, `尺寸 ${label} 须为 1 到 ${MAX_PROJECT_AXIS} 之间的整数`);
    }
  }
  if (!Number.isSafeInteger(intent.planeY) || intent.planeY < I32_MIN || intent.planeY > I32_MAX)
    issue('planeY', '工作平面 Y 须为有效的 32 位整数');
  if (issues.length > 0) return invalid();

  const maxBig: [bigint, bigint, bigint] = [
    BigInt(intent.origin[0]) + BigInt(intent.size[0]) - 1n,
    BigInt(intent.origin[1]) + BigInt(intent.size[1]) - 1n,
    BigInt(intent.origin[2]) + BigInt(intent.size[2]) - 1n,
  ];
  for (let axis = 0; axis < 3; axis++) {
    const label = AXES[axis]!;
    const m = maxBig[axis]!;
    if (m < I32_MIN_BIG || m > I32_MAX_BIG) {
      fields.add('size.' + label);
      issue(
        'origin.' + label,
        `max.${label}=${m.toString()}（origin.${label}+size.${label}-1）超出 i32 范围 [${I32_MIN}, ${I32_MAX}]`,
      );
    }
  }
  if (issues.length > 0) return invalid();

  const max: Point3 = [Number(maxBig[0]), Number(maxBig[1]), Number(maxBig[2])];
  const writableBounds: WritableBounds = { min: intent.origin, max };
  if (intent.planeY < writableBounds.min[1] || intent.planeY > writableBounds.max[1]) {
    issue(
      'planeY',
      `工作平面 planeY=${intent.planeY} 超出可写高度范围 [${writableBounds.min[1]}, ${writableBounds.max[1]}]`,
    );
  }

  const volumeBig = BigInt(intent.size[0]) * BigInt(intent.size[1]) * BigInt(intent.size[2]);
  if (volumeBig > BigInt(MAX_PROJECT_VOLUME)) {
    issue('size', `工程体积 ${volumeBig.toString()} 格超出单次创建预算 ${MAX_PROJECT_VOLUME}`);
  }
  const px = floorDiv16(maxBig[0]) - floorDiv16(BigInt(intent.origin[0])) + 1n;
  const py = floorDiv16(maxBig[1]) - floorDiv16(BigInt(intent.origin[1])) + 1n;
  const pz = floorDiv16(maxBig[2]) - floorDiv16(BigInt(intent.origin[2])) + 1n;
  const pagesBig = px * py * pz;
  const surfaceCells = intent.size[0] * intent.size[2] * depth;
  const bottom = intent.planeY - depth;
  if (bottom < intent.origin[1] && depth > 0) {
    fields.add('planeY');
    issue(
      'surfaceThickness',
      `地表底部 Y=${bottom} 低于最小角 Y=${intent.origin[1]}，请减小厚度或抬高平面`,
    );
  }
  const surfacePages =
    depth > 0
      ? Number(
          px *
            pz *
            (floorDiv16(BigInt(intent.planeY) - 1n) -
              floorDiv16(BigInt(intent.planeY) - BigInt(depth)) +
              1n),
        )
      : 0;
  if (surfaceCells > MAX_SURFACE_CELLS)
    issue('surfaceThickness', `地表铺设超过 ${MAX_SURFACE_CELLS} 格，请缩小范围或厚度`);
  if (surfacePages > MAX_SURFACE_PAGES)
    issue('surfaceThickness', `地表占用 ${surfacePages} 页，超过 ${MAX_SURFACE_PAGES} 页预算`);

  return {
    ok: issues.length === 0,
    writableBounds: issues.length === 0 ? writableBounds : null,
    estimatedCells: Number(volumeBig),
    estimatedPages: Number(pagesBig),
    surfaceCells,
    surfacePages,
    invalidFields: [...fields],
    issues,
  };
}

export function isInsideBounds(p: Point3, bounds: WritableBounds): boolean {
  return (
    p[0] >= bounds.min[0] &&
    p[0] <= bounds.max[0] &&
    p[1] >= bounds.min[1] &&
    p[1] <= bounds.max[1] &&
    p[2] >= bounds.min[2] &&
    p[2] <= bounds.max[2]
  );
}

export function createWorkplaneMeta(bounds: WritableBounds, planeY: number): WorkplaneGridMeta {
  return {
    planeY,
    minX: bounds.min[0],
    maxX: bounds.max[0],
    minZ: bounds.min[2],
    maxZ: bounds.max[2],
    ephemeral: true,
  };
}

function keyOf(p: Point3): string {
  return `${p[0]},${p[1]},${p[2]}`;
}

function intersectRayAabb(ray: Ray3, cell: Point3): number | null {
  let tMin = 0;
  let tMax = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const o = ray.origin[axis]!;
    const d = ray.direction[axis]!;
    const bMin = cell[axis]!;
    const bMax = bMin + 1;
    if (Math.abs(d) < 1e-8) {
      if (o < bMin || o > bMax) return null;
      continue;
    }
    let t1 = (bMin - o) / d;
    let t2 = (bMax - o) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }
  return tMin > 0 ? tMin : null;
}

/**
 * Picks a placement coordinate with existing surfaces taking priority over the ephemeral workplane.
 * Rejects parallel rays and hits outside writable bounds.
 */
export function pickPlacementTarget(
  ray: Ray3,
  bounds: WritableBounds,
  planeY: number,
  existingBlocks: ReadonlyMap<string, string>,
): PickTargetResult {
  // 1. Existing block surface ALWAYS wins over the fallback workplane.
  let bestT = Infinity;
  let bestCell: Point3 | null = null;
  for (const key of existingBlocks.keys()) {
    const [x, y, z] = key.split(',').map(Number);
    const cell: Point3 = [x!, y!, z!];
    const t = intersectRayAabb(ray, cell);
    if (t !== null && t < bestT) {
      bestT = t;
      bestCell = cell;
    }
  }
  if (bestCell) {
    if (!isInsideBounds(bestCell, bounds)) {
      return {
        ok: false,
        code: 'out_of_bounds',
        hit: bestCell,
        message: `已有表面 [${bestCell.join(', ')}] 超出可写边界`,
      };
    }
    return {
      ok: true,
      source: 'existing_surface',
      hit: bestCell,
      message: `命中已有表面 [${bestCell.join(', ')}]`,
    };
  }

  // 2. Fall back to horizontal workplane Y = planeY.
  const dy = ray.direction[1];
  if (Math.abs(dy) < 1e-6) {
    return {
      ok: false,
      code: 'parallel_ray',
      message: '视线与工作平面平行，无法定位落点',
    };
  }
  const t = (planeY - ray.origin[1]) / dy;
  if (t <= 0) {
    return {
      ok: false,
      code: 'behind_origin',
      message: '工作平面位于视线后方',
    };
  }
  const hx = Math.floor(ray.origin[0] + ray.direction[0] * t);
  const hz = Math.floor(ray.origin[2] + ray.direction[2] * t);
  const hit: Point3 = [hx, planeY, hz];
  if (!isInsideBounds(hit, bounds)) {
    return {
      ok: false,
      code: 'out_of_bounds',
      hit,
      message: `落点 [${hit.join(', ')}] 超出可写边界 [${bounds.min.join(',')}]..[${bounds.max.join(',')}]`,
    };
  }
  return {
    ok: true,
    source: 'workplane',
    hit,
    message: `命中工作平面 [${hit.join(', ')}]`,
  };
}

export class EmptyProjectSession {
  private readonly displayName: string;
  private readonly templateId: ProjectTemplateId;
  private readonly platform: 'java' | 'bedrock';
  private readonly version: string;
  private readonly writableBounds: WritableBounds;
  private planeY: number;
  private readonly blocks = new Map<string, string>();
  private dirty = false;

  constructor(archive: SavedEmptyProjectArchive) {
    this.displayName = archive.displayName;
    this.templateId = archive.templateId ?? 'blank_world'; // Legacy archive compatibility
    this.platform = archive.platform;
    this.version = archive.version;
    this.writableBounds = archive.writableBounds;
    this.planeY = archive.planeY;
    for (const [x, y, z, state] of archive.blocks) {
      this.blocks.set(keyOf([x, y, z]), state);
    }
  }

  static createBlank(
    intent: ProjectCreateIntent,
    existingNames: ReadonlySet<string> = new Set(),
  ): EmptyProjectSession {
    const check = validateProjectCreate(intent, existingNames);
    if (!check.ok || !check.writableBounds) {
      throw new Error(check.issues.join('；'));
    }
    const session = new EmptyProjectSession({
      schema: 1,
      displayName: intent.displayName.trim(),
      templateId: intent.templateId,
      platform: intent.platform,
      version: intent.version,
      writableBounds: check.writableBounds,
      planeY: intent.planeY,
      blocks: [],
    });
    if (intent.surfaceBlock) {
      for (let x = check.writableBounds.min[0]; x <= check.writableBounds.max[0]; x++) {
        for (let z = check.writableBounds.min[2]; z <= check.writableBounds.max[2]; z++) {
          for (let layer = 1; layer <= (intent.surfaceThickness ?? 1); layer++) {
            session.blocks.set(keyOf([x, intent.planeY - layer, z]), intent.surfaceBlock);
          }
        }
      }
    }
    return session;
  }

  getBounds(): WritableBounds {
    return this.writableBounds;
  }

  getPlaneY(): number {
    return this.planeY;
  }

  getTemplateId(): ProjectTemplateId {
    return this.templateId;
  }

  getBlockCount(): number {
    return this.blocks.size;
  }

  isDirty(): boolean {
    return this.dirty;
  }

  getWorkplaneMeta(): WorkplaneGridMeta {
    return createWorkplaneMeta(this.writableBounds, this.planeY);
  }

  setBlock(
    at: Point3,
    state: string,
  ): { ok: true } | { ok: false; code: 'out_of_bounds'; message: string } {
    if (!isInsideBounds(at, this.writableBounds)) {
      return {
        ok: false,
        code: 'out_of_bounds',
        message: `坐标 [${at.join(', ')}] 超出可写边界`,
      };
    }
    if (state === 'minecraft:air') {
      this.blocks.delete(keyOf(at));
    } else {
      this.blocks.set(keyOf(at), state);
    }
    this.dirty = true;
    return { ok: true };
  }

  removeBlock(at: Point3): boolean {
    const removed = this.blocks.delete(keyOf(at));
    if (removed) this.dirty = true;
    return removed;
  }

  saveArchive(): SavedEmptyProjectArchive {
    const blocks: Array<readonly [number, number, number, string]> = [];
    for (const [k, state] of [...this.blocks.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const [x, y, z] = k.split(',').map(Number);
      blocks.push([x!, y!, z!, state]);
    }
    this.dirty = false;
    return {
      schema: 1,
      displayName: this.displayName,
      templateId: this.templateId,
      platform: this.platform,
      version: this.version,
      writableBounds: this.writableBounds,
      planeY: this.planeY,
      blocks,
    };
  }

  static reopen(jsonText: string): EmptyProjectSession {
    const parsed = JSON.parse(jsonText) as SavedEmptyProjectArchive;
    return new EmptyProjectSession(parsed);
  }

  pick(ray: Ray3): PickTargetResult {
    return pickPlacementTarget(ray, this.writableBounds, this.planeY, this.blocks);
  }
}
