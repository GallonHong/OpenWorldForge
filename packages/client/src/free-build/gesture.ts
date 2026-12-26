// Single-gesture continuous free-build state machine with dedup, single-undo, Y-rotation, and conflict guards.
import type {
  BlockMaterial,
  Facing,
  GestureMode,
  Point3,
  StrokeCandidate,
  StrokeCommitResult,
} from './types';

const FACING_CW: Record<Facing, Facing> = {
  north: 'east',
  east: 'south',
  south: 'west',
  west: 'north',
};

export function rotateMaterialY(material: BlockMaterial): BlockMaterial {
  const props = { ...(material.properties ?? {}) };
  if (typeof props.facing === 'string' && props.facing in FACING_CW) {
    props.facing = FACING_CW[props.facing as Facing];
  } else if (props.axis === 'x') {
    props.axis = 'z';
  } else if (props.axis === 'z') {
    props.axis = 'x';
  }
  return { id: material.id, properties: props };
}

export function formatBlockState(mat: BlockMaterial): string {
  const entries = Object.entries(mat.properties ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return mat.id;
  return `${mat.id}[${entries.map(([k, v]) => `${k}=${String(v)}`).join(',')}]`;
}

function keyOf(p: Point3): string {
  return `${p[0]},${p[1]},${p[2]}`;
}

/** Match crates/world/src/tools/shapes.rs::line, including negative half steps.
 * Canonicalize endpoints for tie-breaking, then return samples in drag order. */
export function interpolateLine3(from: Point3, to: Point3): Point3[] {
  const reverse = (from[0] - to[0] || from[1] - to[1] || from[2] - to[2]) > 0;
  const [a, b] = reverse ? [to, from] : [from, to];
  const diff = b.map((v, i) => v - a[i]!);
  const steps = Math.max(...diff.map(Math.abs));
  if (steps === 0) return [to];
  if (!Number.isSafeInteger(steps) || steps >= 65_536) throw new RangeError('单笔最多 65,536 格');
  const points: Point3[] = [];
  for (let k = 0; k <= steps; k++) {
    const step = (axis: number) => {
      const delta = diff[axis]!;
      return (
        a[axis]! + Math.sign(delta) * Math.floor((2 * k * Math.abs(delta) + steps) / (2 * steps))
      );
    };
    points.push([step(0), step(1), step(2)]);
  }
  return reverse ? points.reverse() : points;
}

export class FreeBuildSession {
  private readonly blocks = new Map<string, string>();
  private readonly protectedCells = new Set<string>();
  private readonly hotbar: (BlockMaterial | null)[] = new Array(9).fill(null);
  private activeSlot = 0;
  private activeMaterial: BlockMaterial = { id: 'minecraft:stone_bricks' };
  private gestureMode: GestureMode = 'place';
  private pending: Map<string, StrokeCandidate> | null = null;
  private lastSampled: Point3 | null = null;
  private history: Array<Array<[string, string | null]>> = [];
  private cursor = 0;
  private imeComposing = false;

  constructor(protectedCoords: readonly Point3[] = []) {
    for (const p of protectedCoords) this.protectedCells.add(keyOf(p));
    this.hotbar[0] = { id: 'minecraft:stone_bricks' };
    this.hotbar[1] = { id: 'minecraft:oak_planks' };
    this.hotbar[2] = {
      id: 'minecraft:oak_stairs',
      properties: { facing: 'north', half: 'bottom' },
    };
    this.hotbar[3] = { id: 'minecraft:glass_pane' };
  }

  setImeComposing(active: boolean): void {
    this.imeComposing = active;
  }

  selectSlot(index: number, opts?: { shiftKey?: boolean }): boolean {
    // Shift+1..3 belongs to camera slot recording and must not hijack hotbar switching.
    if (this.imeComposing || opts?.shiftKey || index < 0 || index > 8) return false;
    this.activeSlot = index;
    const mat = this.hotbar[index];
    if (mat) this.activeMaterial = mat;
    return true;
  }

  getActiveSlot(): number {
    return this.activeSlot;
  }

  getActiveMaterial(): BlockMaterial {
    return this.activeMaterial;
  }

  setActiveMaterial(mat: BlockMaterial): void {
    this.activeMaterial = mat;
    this.hotbar[this.activeSlot] = mat;
  }

  rotateActiveY(): BlockMaterial {
    this.activeMaterial = rotateMaterialY(this.activeMaterial);
    return this.activeMaterial;
  }

  setProtectedCoords(coords: readonly Point3[]): void {
    this.protectedCells.clear();
    for (const p of coords) this.protectedCells.add(keyOf(p));
  }

  getBlock(at: Point3): string | undefined {
    return this.blocks.get(keyOf(at));
  }

  getBlockCount(): number {
    return this.blocks.size;
  }

  getAllBlocks(): Map<string, string> {
    return new Map(this.blocks);
  }

  getPendingCandidates(): StrokeCandidate[] {
    return this.pending ? [...this.pending.values()] : [];
  }

  eyedropper(at: Point3): BlockMaterial | null {
    const raw = this.blocks.get(keyOf(at));
    if (!raw) return null;
    const match = /^([^[]+)(?:\[(.*)\])?$/.exec(raw);
    if (!match) return null;
    const properties: Record<string, string> = {};
    if (match[2]) {
      for (const pair of match[2].split(',')) {
        const [k, v] = pair.split('=');
        if (k && v !== undefined) properties[k] = v;
      }
    }
    this.activeMaterial = { id: match[1]!, properties };
    return this.activeMaterial;
  }

  beginGesture(mode: GestureMode): boolean {
    if (this.imeComposing) return false;
    this.gestureMode = mode;
    this.lastSampled = null;
    if (mode === 'place' || mode === 'erase') {
      this.pending = new Map();
      return true;
    }
    this.pending = null;
    return false;
  }

  sampleHit(at: Point3): void {
    if (!this.pending) return;
    const pts = this.lastSampled ? interpolateLine3(this.lastSampled, at) : [at];
    for (const p of pts) {
      if (this.gestureMode === 'erase') {
        this.pending.set(keyOf(p), { at: p, material: { id: 'minecraft:air' } });
      } else if (this.gestureMode === 'place') {
        this.pending.set(keyOf(p), { at: p, material: this.activeMaterial });
      }
    }
    this.lastSampled = at;
  }

  cancelGesture(reason: 'escape' | 'blur' = 'escape'): StrokeCommitResult {
    this.pending = null;
    this.lastSampled = null;
    return {
      ok: false,
      zeroWrite: true,
      code: reason === 'blur' ? 'blur' : 'cancelled',
      netChanged: 0,
      message: reason === 'blur' ? '失焦已取消连续笔划，零改动' : '已按 Esc 取消连续笔划，零改动',
    };
  }

  commitGesture(): StrokeCommitResult {
    if (this.imeComposing) {
      return {
        ok: false,
        zeroWrite: true,
        code: 'ime_blocked',
        netChanged: 0,
        message: '中文输入法组合态中忽略提交',
      };
    }
    if (!this.pending || this.pending.size === 0) {
      this.pending = null;
      return {
        ok: false,
        zeroWrite: true,
        code: 'empty',
        netChanged: 0,
        message: '无待应用候选',
      };
    }

    const candidates = [...this.pending.values()];
    for (const c of candidates) {
      if (this.protectedCells.has(keyOf(c.at))) {
        this.pending = null;
        this.lastSampled = null;
        return {
          ok: false,
          zeroWrite: true,
          code: 'protected_conflict',
          netChanged: 0,
          conflictCoord: c.at,
          message: `笔划经过受保护格 [${c.at.join(', ')}]，整笔已拒绝（零改动）`,
        };
      }
    }

    const diff: Array<[string, string | null]> = [];
    for (const c of candidates) {
      const k = keyOf(c.at);
      const prev = this.blocks.get(k) ?? null;
      const next = c.material.id === 'minecraft:air' ? null : formatBlockState(c.material);
      if (prev === next) continue;
      diff.push([k, prev]);
      if (next === null) this.blocks.delete(k);
      else this.blocks.set(k, next);
    }
    this.pending = null;
    this.lastSampled = null;
    if (diff.length > 0) {
      this.history = this.history.slice(0, this.cursor);
      this.history.push(diff);
      this.cursor += 1;
    }
    return {
      ok: true,
      zeroWrite: false,
      netChanged: diff.length,
      message: `已提交连续笔划：净变化 ${diff.length} 格（单次撤销）`,
    };
  }

  undo(): number {
    if (this.cursor === 0) return 0;
    this.cursor -= 1;
    const diff = this.history[this.cursor]!;
    for (const [k, prev] of diff) {
      if (prev === null) this.blocks.delete(k);
      else this.blocks.set(k, prev);
    }
    return diff.length;
  }

  /**
   * Places decoded structure voxels while distinguishing explicit air from omitted structure void (-1):
   * - Explicit `minecraft:air` clears any existing block at the destination cell.
   * - Coordinates omitted from `voxels` (encoded as -1 in `.mcstructure`) leave existing blocks untouched.
   */
  placeImportedBlocks(
    offset: Point3,
    voxels: readonly { x: number; y: number; z: number; state: string }[],
  ): number {
    let applied = 0;
    for (const v of voxels) {
      const k = keyOf([offset[0] + v.x, offset[1] + v.y, offset[2] + v.z]);
      if (v.state === 'minecraft:air') {
        this.blocks.delete(k);
      } else {
        this.blocks.set(k, v.state);
      }
      applied += 1;
    }
    return applied;
  }
}
