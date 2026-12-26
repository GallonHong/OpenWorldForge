// Core multi-selection algebra, paged masks, single-gesture preview, undo/redo, and tool gating.
import { coordKey, parseCoordKey } from './stone-gate-fixture';
import type {
  Box3,
  CommitCheckResult,
  MultiSelectionToolInfo,
  PageSelectionMask,
  Point3,
  SelectionBoxOp,
  SelectionError,
  SelectionOpMode,
  SelectionSnapshot,
} from './types';

export const MAX_MULTI_SELECTION_CELLS = 65_536;

export const MULTI_SELECTION_KEYMAP = Object.freeze([
  { input: 'B + 左键拖动', mode: 'replace' as const, label: '替换当前选区' },
  { input: 'Shift + 拖动 / 单击', mode: 'add' as const, label: '追加到选区（去重）' },
  { input: 'Alt + 拖动 / 单击', mode: 'subtract' as const, label: '从选区扣除（形成孔洞）' },
  { input: 'Esc / 窗口失焦', mode: 'cancel' as const, label: '取消当前未提交拖动' },
  { input: 'Ctrl + Z / Ctrl + Y', mode: 'history' as const, label: '撤销 / 重做一次手势' },
]);

export function normalizeBox(a: Point3, b: Point3): Box3 {
  return {
    min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])],
    max: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])],
  };
}

export function boxVolume(box: Box3): bigint {
  const dx = BigInt(box.max[0]) - BigInt(box.min[0]) + 1n;
  const dy = BigInt(box.max[1]) - BigInt(box.min[1]) + 1n;
  const dz = BigInt(box.max[2]) - BigInt(box.min[2]) + 1n;
  return dx * dy * dz;
}

export function splitPage(p: Point3): { page: Point3; slot: number } {
  const px = Math.floor(p[0] / 16);
  const py = Math.floor(p[1] / 16);
  const pz = Math.floor(p[2] / 16);
  const lx = p[0] - px * 16;
  const ly = p[1] - py * 16;
  const lz = p[2] - pz * 16;
  return { page: [px, py, pz], slot: lx + 16 * lz + 256 * ly };
}

function resolveModeFromModifiers(
  defaultMode: SelectionOpMode,
  mods: { shiftKey?: boolean; altKey?: boolean } = {},
): SelectionOpMode {
  if (mods.altKey) return 'subtract';
  if (mods.shiftKey) return 'add';
  return defaultMode;
}

export function listToolsForSelection(
  snapshot: Pick<SelectionSnapshot, 'isDiscontinuous' | 'hasHoles' | 'totalCells'> & {
    readonly isFullBox?: boolean;
  },
): MultiSelectionToolInfo[] {
  const isFullBox = snapshot.isFullBox ?? (!snapshot.isDiscontinuous && !snapshot.hasHoles);
  const singleOnlyDisabled =
    snapshot.totalCells === 0 || !isFullBox || snapshot.isDiscontinuous || snapshot.hasHoles;
  const reason = snapshot.hasHoles
    ? '当前选区包含孔洞，单框几何操作已禁用'
    : snapshot.isDiscontinuous
      ? '当前选区不连续，请切换为单个包围盒后再使用'
      : snapshot.totalCells === 0
        ? '选区为空'
        : '当前选区未填满外包盒（存在边缘缺格或 L 形凹口），单框几何操作已禁用';
  return [
    {
      id: 'fill',
      label: '填充方块',
      status: snapshot.totalCells > 0 ? 'supported' : 'disabled_multi',
      reason: snapshot.totalCells > 0 ? '逐格作用于当前去重选区，跳过孔洞' : '选区为空',
    },
    {
      id: 'replace',
      label: '按滤镜替换',
      status: snapshot.totalCells > 0 ? 'supported' : 'disabled_multi',
      reason: snapshot.totalCells > 0 ? '仅替换选中格内匹配方块' : '选区为空',
    },
    {
      id: 'clear',
      label: '清除为空气',
      status: snapshot.totalCells > 0 ? 'supported' : 'disabled_multi',
      reason: snapshot.totalCells > 0 ? '保留孔洞与未选中区域' : '选区为空',
    },
    {
      id: 'protect',
      label: '保护区校验',
      status: snapshot.totalCells > 0 ? 'supported' : 'disabled_multi',
      reason: snapshot.totalCells > 0 ? '仅校验选中格；孔内受保护不报错' : '选区为空',
    },
    {
      id: 'array',
      label: '线性阵列',
      status: singleOnlyDisabled
        ? snapshot.hasHoles
          ? 'disabled_holes'
          : 'disabled_multi'
        : 'supported',
      reason: singleOnlyDisabled ? reason : '可用（当前为连续单框）',
    },
    {
      id: 'mirror',
      label: '镜像翻转',
      status: singleOnlyDisabled
        ? snapshot.hasHoles
          ? 'disabled_holes'
          : 'disabled_multi'
        : 'supported',
      reason: singleOnlyDisabled ? reason : '可用（当前为连续单框）',
    },
  ];
}

function buildPageMasks(
  cells: Set<string>,
  voxels: ReadonlyMap<string, string>,
): { pageMasks: PageSelectionMask[]; nonAirCells: number; bounds: Box3 | null } {
  const byPage = new Map<string, { page: Point3; slots: number[]; nonAirCount: number }>();
  let nonAirCells = 0;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const key of cells) {
    const p = parseCoordKey(key);
    minX = Math.min(minX, p[0]);
    minY = Math.min(minY, p[1]);
    minZ = Math.min(minZ, p[2]);
    maxX = Math.max(maxX, p[0]);
    maxY = Math.max(maxY, p[1]);
    maxZ = Math.max(maxZ, p[2]);
    const isNonAir = isNonAirState(voxels.get(key));
    if (isNonAir) nonAirCells += 1;
    const { page, slot } = splitPage(p);
    const pKey = `${page[0]},${page[1]},${page[2]}`;
    let entry = byPage.get(pKey);
    if (!entry) {
      entry = { page, slots: [], nonAirCount: 0 };
      byPage.set(pKey, entry);
    }
    entry.slots.push(slot);
    if (isNonAir) entry.nonAirCount += 1;
  }

  const pageMasks: PageSelectionMask[] = [...byPage.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, v]) => ({
      page: v.page,
      key,
      count: v.slots.length,
      nonAirCount: v.nonAirCount,
      slots: v.slots.sort((a, b) => a - b),
    }));

  const bounds: Box3 | null =
    cells.size === 0
      ? null
      : {
          min: [minX, minY, minZ],
          max: [maxX, maxY, maxZ],
        };
  return { pageMasks, nonAirCells, bounds };
}

function isNonAirState(state?: string): boolean {
  return Boolean(
    state &&
    state !== 'minecraft:air' &&
    state !== 'minecraft:cave_air' &&
    state !== 'minecraft:void_air',
  );
}

const MAX_HOLE_SCAN_VOLUME = BigInt(MAX_MULTI_SELECTION_CELLS * 4);

function computeBounds(cellKeys: Iterable<string>): Box3 | null {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let any = false;
  for (const key of cellKeys) {
    any = true;
    const p = parseCoordKey(key);
    minX = Math.min(minX, p[0]);
    minY = Math.min(minY, p[1]);
    minZ = Math.min(minZ, p[2]);
    maxX = Math.max(maxX, p[0]);
    maxY = Math.max(maxY, p[1]);
    maxZ = Math.max(maxZ, p[2]);
  }
  return any ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null;
}

/**
 * Axis-symmetric hole detection over any bounded 1D/2D/3D component without iterating unbounded gaps.
 * Detects both enclosed cavities (via padded exterior flood-fill along active axes) and axis-bracketed
 * interior notches (missing cell flanked by selected cells on both sides of any active axis).
 */
function hasHoleInBoundedComponent(cells: ReadonlySet<string>, bounds: Box3): boolean {
  const vol = boxVolume(bounds);
  if (vol === BigInt(cells.size) || vol > MAX_HOLE_SCAN_VOLUME) {
    return false;
  }
  const activeAxes: (0 | 1 | 2)[] = [];
  for (const axis of [0, 1, 2] as const) {
    if (bounds.max[axis] > bounds.min[axis]) activeAxes.push(axis);
  }
  if (activeAxes.length === 0) return false;

  // Axis-symmetric bracketed notch check: works identically across XY, XZ, YZ planes and 3D volumes.
  for (let x = bounds.min[0]; x <= bounds.max[0]; x++) {
    for (let y = bounds.min[1]; y <= bounds.max[1]; y++) {
      for (let z = bounds.min[2]; z <= bounds.max[2]; z++) {
        const k = coordKey([x, y, z]);
        if (cells.has(k)) continue;
        for (const axis of activeAxes) {
          const prev: [number, number, number] = [x, y, z];
          const next: [number, number, number] = [x, y, z];
          prev[axis] -= 1;
          next[axis] += 1;
          if (cells.has(coordKey(prev)) && cells.has(coordKey(next))) {
            return true;
          }
        }
      }
    }
  }

  // Enclosed cavity check via exterior flood-fill on active axes (with 1-cell padding).
  const padMin: [number, number, number] = [...bounds.min];
  const padMax: [number, number, number] = [...bounds.max];
  for (const axis of activeAxes) {
    padMin[axis] -= 1;
    padMax[axis] += 1;
  }
  const startKey = coordKey(padMin);
  const visitedExt = new Set<string>([startKey]);
  const queue: Point3[] = [padMin];
  while (queue.length > 0) {
    const cur = queue.pop()!;
    for (const axis of activeAxes) {
      for (const delta of [-1, 1] as const) {
        const nxt: [number, number, number] = [cur[0], cur[1], cur[2]];
        nxt[axis] += delta;
        if (nxt[axis] < padMin[axis] || nxt[axis] > padMax[axis]) continue;
        const nk = coordKey(nxt);
        if (visitedExt.has(nk) || cells.has(nk)) continue;
        visitedExt.add(nk);
        queue.push(nxt);
      }
    }
  }

  for (let x = bounds.min[0]; x <= bounds.max[0]; x++) {
    for (let y = bounds.min[1]; y <= bounds.max[1]; y++) {
      for (let z = bounds.min[2]; z <= bounds.max[2]; z++) {
        const k = coordKey([x, y, z]);
        if (!cells.has(k) && !visitedExt.has(k)) {
          return true;
        }
      }
    }
  }
  return false;
}

export function checkConnectedAndHoles(
  cells: Set<string>,
  bounds: Box3 | null,
): { isDiscontinuous: boolean; hasHoles: boolean; isFullBox: boolean } {
  if (!bounds || cells.size === 0) {
    return { isDiscontinuous: false, hasHoles: false, isFullBox: false };
  }
  if (cells.size === 1) {
    return { isDiscontinuous: false, hasHoles: false, isFullBox: true };
  }
  const volume = boxVolume(bounds);
  const isFullBox = volume === BigInt(cells.size);

  // Split into 6-connected components; never iterate unbounded gaps between distant components.
  const visited = new Set<string>();
  const components: Set<string>[] = [];
  for (const seed of cells) {
    if (visited.has(seed)) continue;
    const comp = new Set<string>([seed]);
    visited.add(seed);
    const queue: string[] = [seed];
    while (queue.length > 0) {
      const cur = parseCoordKey(queue.pop()!);
      for (const [dx, dy, dz] of [
        [1, 0, 0],
        [-1, 0, 0],
        [0, 1, 0],
        [0, -1, 0],
        [0, 0, 1],
        [0, 0, -1],
      ] as const) {
        const nk = coordKey([cur[0] + dx, cur[1] + dy, cur[2] + dz]);
        if (cells.has(nk) && !visited.has(nk)) {
          visited.add(nk);
          comp.add(nk);
          queue.push(nk);
        }
      }
    }
    components.push(comp);
  }
  const isDiscontinuous = components.length > 1;

  let hasHoles = false;
  if (!isFullBox) {
    for (const comp of components) {
      const compBounds = computeBounds(comp);
      if (compBounds && hasHoleInBoundedComponent(comp, compBounds)) {
        hasHoles = true;
        break;
      }
    }
  }

  return { isDiscontinuous, hasHoles, isFullBox };
}

interface HistoryEntry {
  readonly cells: Set<string>;
  readonly ops: SelectionBoxOp[];
  readonly activeBox: Box3 | null;
  readonly activeBoxId: number | null;
}

export class MultiSelectionSession {
  private readonly voxels: ReadonlyMap<string, string>;
  private readonly protectedCells = new Set<string>();
  private cells = new Set<string>();
  private ops: SelectionBoxOp[] = [];
  private activeBox: Box3 | null = null;
  private activeBoxId: number | null = null;
  private nextId = 1;
  private history: HistoryEntry[] = [
    { cells: new Set(), ops: [], activeBox: null, activeBoxId: null },
  ];
  private cursor = 0;
  private drag: { start: Point3; end: Point3; mode: SelectionOpMode; nonAirOnly: boolean } | null =
    null;
  private flightActive = false;
  private lastNotice = '就绪 · 支持替换 / 追加 / 扣除与仅非空气';

  constructor(voxels: ReadonlyMap<string, string>, protectedCoords: readonly Point3[] = []) {
    this.voxels = voxels;
    for (const p of protectedCoords) {
      this.protectedCells.add(coordKey(p));
    }
  }

  setFlightActive(active: boolean): void {
    this.flightActive = active;
    if (active && this.drag) {
      this.drag = null;
      this.lastNotice = '进入透视飞行，已取消未提交的选区拖动';
    }
  }

  setProtectedCoords(coords: readonly Point3[]): void {
    this.protectedCells.clear();
    for (const p of coords) {
      this.protectedCells.add(coordKey(p));
    }
  }

  beginDrag(
    start: Point3,
    mode: SelectionOpMode,
    nonAirOnly: boolean,
    mods?: { shiftKey?: boolean; altKey?: boolean },
  ): { ok: true } | SelectionError {
    if (this.flightActive) {
      return { ok: false, code: 'flight_active', message: '飞行模式中禁止框选' };
    }
    this.drag = {
      start,
      end: start,
      mode: resolveModeFromModifiers(mode, mods),
      nonAirOnly,
    };
    this.lastNotice = '正在拖动预览，松手前不修改已提交选区';
    return { ok: true };
  }

  updateDrag(end: Point3): { ok: true } | SelectionError {
    if (!this.drag) {
      return { ok: false, code: 'no_active_drag', message: '当前没有活动拖动' };
    }
    const box = normalizeBox(this.drag.start, end);
    if (boxVolume(box) > BigInt(MAX_MULTI_SELECTION_CELLS)) {
      return {
        ok: false,
        code: 'over_budget',
        message: `单次选区超出 ${MAX_MULTI_SELECTION_CELLS.toLocaleString()} 格上限`,
      };
    }
    this.drag.end = end;
    return { ok: true };
  }

  cancelDrag(reason: 'escape' | 'blur' = 'escape'): void {
    if (!this.drag) return;
    this.drag = null;
    this.lastNotice = reason === 'blur' ? '窗口失焦，已放弃未提交拖动' : '已按 Esc 取消未提交拖动';
  }

  commitDrag(): { ok: true; snapshot: SelectionSnapshot } | SelectionError {
    if (!this.drag) {
      return { ok: false, code: 'no_active_drag', message: '当前没有活动拖动' };
    }
    const { start, end, mode, nonAirOnly } = this.drag;
    this.drag = null;
    return this.applyBox(mode, start, end, nonAirOnly, `拖动${mode}`);
  }

  applyBox(
    mode: SelectionOpMode,
    a: Point3,
    b: Point3,
    nonAirOnly: boolean,
    label?: string,
  ): { ok: true; snapshot: SelectionSnapshot } | SelectionError {
    if (this.flightActive) {
      return { ok: false, code: 'flight_active', message: '飞行模式中禁止修改选区' };
    }
    if (![...a, ...b].every(Number.isInteger)) {
      return { ok: false, code: 'invalid_coords', message: '选区角点必须为整数坐标' };
    }
    const box = normalizeBox(a, b);
    const vol = boxVolume(box);
    if (vol > BigInt(MAX_MULTI_SELECTION_CELLS)) {
      return {
        ok: false,
        code: 'over_budget',
        message: `单次选区 ${vol.toString()} 格超出 ${MAX_MULTI_SELECTION_CELLS} 格预算`,
      };
    }

    const next = mode === 'replace' ? new Set<string>() : new Set<string>(this.cells);
    for (let x = box.min[0]; x <= box.max[0]; x++) {
      for (let y = box.min[1]; y <= box.max[1]; y++) {
        for (let z = box.min[2]; z <= box.max[2]; z++) {
          const key = coordKey([x, y, z]);
          if (nonAirOnly && !isNonAirState(this.voxels.get(key))) continue;
          if (mode === 'subtract') next.delete(key);
          else next.add(key);
        }
      }
    }

    if (next.size > MAX_MULTI_SELECTION_CELLS) {
      return {
        ok: false,
        code: 'over_budget',
        message: `累计去重选区 ${next.size} 格超出 ${MAX_MULTI_SELECTION_CELLS} 格预算`,
      };
    }

    const id = this.nextId++;
    const op: SelectionBoxOp = { id, mode, min: box.min, max: box.max, nonAirOnly, label };
    const nextOps = mode === 'replace' ? [op] : [...this.ops, op];
    this.cells = next;
    this.ops = nextOps;
    this.activeBox = box;
    this.activeBoxId = id;
    this.history = this.history.slice(0, this.cursor + 1);
    this.history.push({
      cells: new Set(this.cells),
      ops: [...this.ops],
      activeBox: this.activeBox,
      activeBoxId: this.activeBoxId,
    });
    this.cursor += 1;
    this.lastNotice = `已${mode === 'add' ? '追加' : mode === 'subtract' ? '扣除' : '替换'} · 当前去重 ${this.cells.size} 格`;
    return { ok: true, snapshot: this.snapshot() };
  }

  applyCell(
    mode: SelectionOpMode,
    at: Point3,
    nonAirOnly = false,
  ): { ok: true; snapshot: SelectionSnapshot } | SelectionError {
    return this.applyBox(mode, at, at, nonAirOnly, `单格${mode}`);
  }

  checkCommit(): CommitCheckResult {
    if (this.cells.size === 0) {
      return {
        ok: false,
        zeroWrite: true,
        code: 'empty_selection',
        affectedCells: 0,
        conflictCoords: [],
        message: '选区为空，未执行任何修改',
      };
    }
    const conflicts: Point3[] = [];
    for (const key of this.cells) {
      if (this.protectedCells.has(key)) {
        conflicts.push(parseCoordKey(key));
      }
    }
    conflicts.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    if (conflicts.length > 0) {
      return {
        ok: false,
        zeroWrite: true,
        code: 'protected_conflict',
        affectedCells: 0,
        conflictCoords: conflicts,
        message: `选区包含 ${conflicts.length} 个受保护方块（首个 [${conflicts[0]!.join(', ')}]），整笔操作已拒绝`,
      };
    }
    return {
      ok: true,
      zeroWrite: false,
      affectedCells: this.cells.size,
      conflictCoords: [],
      message: `可安全应用至 ${this.cells.size} 格（孔内保护不触发冲突）`,
    };
  }

  undo(): SelectionSnapshot {
    if (this.cursor > 0) {
      this.cursor -= 1;
      const entry = this.history[this.cursor]!;
      this.cells = new Set(entry.cells);
      this.ops = [...entry.ops];
      this.activeBox = entry.activeBox;
      this.activeBoxId = entry.activeBoxId;
      this.lastNotice = `已撤销 · 恢复至 ${this.cells.size} 格`;
    }
    return this.snapshot();
  }

  redo(): SelectionSnapshot {
    if (this.cursor < this.history.length - 1) {
      this.cursor += 1;
      const entry = this.history[this.cursor]!;
      this.cells = new Set(entry.cells);
      this.ops = [...entry.ops];
      this.activeBox = entry.activeBox;
      this.activeBoxId = entry.activeBoxId;
      this.lastNotice = `已重做 · 当前 ${this.cells.size} 格`;
    }
    return this.snapshot();
  }

  getSelectedCoords(): Point3[] {
    return [...this.cells]
      .map(parseCoordKey)
      .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  }

  snapshot(): SelectionSnapshot {
    const { pageMasks, nonAirCells, bounds } = buildPageMasks(this.cells, this.voxels);
    const { isDiscontinuous, hasHoles, isFullBox } = checkConnectedAndHoles(this.cells, bounds);
    let pendingPreviewCells = 0;
    if (this.drag) {
      const box = normalizeBox(this.drag.start, this.drag.end);
      pendingPreviewCells = Number(boxVolume(box));
    }
    return {
      totalCells: this.cells.size,
      nonAirCells,
      pageCount: pageMasks.length,
      pageMasks,
      activeBox: this.activeBox,
      activeBoxId: this.activeBoxId,
      isDiscontinuous,
      hasHoles,
      isFullBox,
      bounds,
      opCount: this.ops.length,
      historyDepth: this.cursor,
      canUndo: this.cursor > 0,
      canRedo: this.cursor < this.history.length - 1,
      dragActive: this.drag !== null,
      pendingPreviewCells,
      flightBlocked: this.flightActive,
      notice: this.lastNotice,
    };
  }
}
