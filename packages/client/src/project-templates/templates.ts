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
      description: '预铺草方块地表，便于大规模街道与地形测试。',
      defaultSize: [64, 32, 64],
      defaultOrigin: [-32, 60, -32],
      defaultPlaneY: 64,
      defaultSurfaceBlock: 'minecraft:grass_block',
    },
    building_workbench: {
      id: 'building_workbench',
      name: '建筑工作台',
      description: '适合单体小屋与蓝图资产打样的中等工作区。',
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
  const name = intent.displayName.trim();
  if (!name) issues.push('显示名称不能为空');
  else if (existingNames.has(name)) issues.push(`已存在同名工程：${name}`);

  if (![...intent.origin, ...intent.size, intent.planeY].every(Number.isInteger)) {
    issues.push('原点、尺寸与工作平面高度必须为整数');
  }
  if (intent.size.some((v) => v <= 0)) {
    issues.push('三轴尺寸必须全部大于 0');
  }
  if (issues.length > 0) {
    return { ok: false, writableBounds: null, estimatedCells: 0, estimatedPages: 0, issues };
  }

  const max: Point3 = [
    intent.origin[0] + intent.size[0] - 1,
    intent.origin[1] + intent.size[1] - 1,
    intent.origin[2] + intent.size[2] - 1,
  ];
  const writableBounds: WritableBounds = { min: intent.origin, max };
  if (intent.planeY < writableBounds.min[1] || intent.planeY > writableBounds.max[1]) {
    issues.push(
      `工作平面 Y=${intent.planeY} 超出可写高度范围 [${writableBounds.min[1]}, ${writableBounds.max[1]}]`,
    );
  }

  const estimatedCells = intent.size[0] * intent.size[1] * intent.size[2];
  if (estimatedCells > MAX_PROJECT_VOLUME) {
    issues.push(`工程体积 ${estimatedCells} 格超出单次创建预算 ${MAX_PROJECT_VOLUME}`);
  }
  const px = Math.floor(max[0] / 16) - Math.floor(intent.origin[0] / 16) + 1;
  const py = Math.floor(max[1] / 16) - Math.floor(intent.origin[1] / 16) + 1;
  const pz = Math.floor(max[2] / 16) - Math.floor(intent.origin[2] / 16) + 1;
  const estimatedPages = px * py * pz;

  return {
    ok: issues.length === 0,
    writableBounds,
    estimatedCells,
    estimatedPages,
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
          session.blocks.set(keyOf([x, intent.planeY - 1, z]), intent.surfaceBlock);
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
