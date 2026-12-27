// P1-16 Rev 2 terrain layer, ridge object, and viewport brush types + pure TS web simulation.
// Matches crates/session/src/editing/terrain.rs serde JSON schema 1:1.
import { invoke } from '@tauri-apps/api/core';

export interface TerrainFeedback {
  columns: [number, number, number, number][];
  warning?: string;
}

export function terrainFeedbackFor(token: number, op: TerrainAction): Promise<TerrainFeedback> {
  return invoke<TerrainFeedback>('terrain_feedback', { token, op });
}

export function streetFeedbackFor(
  token: number,
  op: import('./district').DistrictRequest,
): Promise<TerrainFeedback> {
  return invoke<TerrainFeedback>('street_feedback', { token, op });
}

export type TerrainFalloff = 'linear' | 'smooth';
export type TerrainBrushTool = 'raise' | 'lower' | 'flatten' | 'smooth';

export type TerrainBlend =
  | { mode: 'set'; target: number }
  | { mode: 'raiseTo'; target: number }
  | { mode: 'lowerTo'; target: number }
  | { mode: 'offset'; amount: number }
  | { mode: 'smooth'; kernel_radius: number; iterations: number };

export type TerrainSpace = { kind: 'world' } | { kind: 'object'; object_id: number };

export interface TerrainObjectState {
  id: number;
  name: string;
  start: [number, number];
  end: [number, number];
  radius: number;
  strength: number;
  falloff: TerrainFalloff;
  blend: TerrainBlend;
  enabled: boolean;
  hidden: boolean;
  locked: boolean;
}

export interface TerrainLayerState {
  id: number;
  name: string;
  samples?: [number, number][];
  start: [number, number];
  end: [number, number];
  radius: number;
  strength: number;
  falloff: TerrainFalloff;
  blend: TerrainBlend;
  space: TerrainSpace;
  enabled: boolean;
  hidden: boolean;
  locked: boolean;
}

export interface TerrainDocument {
  schema: 1;
  nextId: number;
  objects: TerrainObjectState[];
  layers: TerrainLayerState[];
  areas?: TerrainArea[];
  pins?: [number, number][];
  saplings?: { at: [number, number]; tree: TreeAsset }[];
}

export interface TreeAsset {
  assetId: string;
  version: number;
  name: string;
  digest: string;
  palette: string[];
  blocks: [number, number, number, number][];
}

export type AreaRecipe =
  | { kind: 'forest'; density: number }
  | { kind: 'mountain'; height: number }
  | { kind: 'wooded'; height: number; density: number }
  | { kind: 'lake'; depth: number; level: number }
  | { kind: 'reserve' };
export interface TerrainArea {
  understory?: number;
  reeds?: number;
  painted?: [number, number, number][];
  tree?: TreeAsset;
  id: number;
  name: string;
  outline: [number, number][];
  feather: number;
  seed: number;
  recipe: AreaRecipe;
}

export type TerrainTarget = { kind: 'object'; id: number } | { kind: 'layer'; id: number };

export type TerrainAction =
  | { op: 'supports'; from: [number, number]; to: [number, number] }
  | { op: 'putArea'; area: Omit<TerrainArea, 'id'> & { id?: number } }
  | { op: 'deleteArea'; id: number }
  | { op: 'tree'; at: [number, number]; remove: boolean; tree?: TreeAsset }
  | { op: 'moveTree'; at: [number, number]; to: [number, number] }
  | { op: 'retainTree'; at: [number, number] }
  | {
      op: 'forestBrush';
      area: Omit<TerrainArea, 'id'> & { id?: number };
      samples: [number, number][];
      radius: number;
      erase: boolean;
    }
  | {
      op: 'brush';
      name: string;
      samples: [number, number][];
      radius: number;
      strength: number;
      falloff: TerrainFalloff;
      blend: TerrainBlend;
      space: TerrainSpace;
    }
  | {
      op: 'addObject';
      name: string;
      start: [number, number];
      end: [number, number];
      radius: number;
      strength: number;
      falloff: TerrainFalloff;
      blend: TerrainBlend;
    }
  | { op: 'moveObject'; id: number; delta: [number, number] }
  | {
      op: 'updateObject';
      id: number;
      name?: string | null;
      start?: [number, number] | null;
      end?: [number, number] | null;
      radius?: number | null;
      strength?: number | null;
      falloff?: TerrainFalloff | null;
      blend?: TerrainBlend | null;
      enabled?: boolean | null;
      hidden?: boolean | null;
    }
  | { op: 'deleteObject'; id: number; detach_to_world: boolean }
  | {
      op: 'addStroke';
      name: string;
      start: [number, number];
      end: [number, number];
      radius: number;
      strength: number;
      falloff: TerrainFalloff;
      blend: TerrainBlend;
      space: TerrainSpace;
    }
  | {
      op: 'updateStroke';
      id: number;
      name?: string | null;
      start?: [number, number] | null;
      end?: [number, number] | null;
      radius?: number | null;
      strength?: number | null;
      falloff?: TerrainFalloff | null;
      blend?: TerrainBlend | null;
      space?: TerrainSpace | null;
      enabled?: boolean | null;
      hidden?: boolean | null;
    }
  | { op: 'reorderStroke'; id: number; to_index: number }
  | { op: 'deleteStroke'; id: number }
  | { op: 'setLock'; target: TerrainTarget; locked: boolean };

export interface TerrainStrokeInput {
  samples?: [number, number][];
  start: [number, number];
  end: [number, number];
  hitY: number;
}

export interface BrushActionOptions {
  radius: number;
  strength: number;
  falloff: TerrainFalloff;
  flattenTarget: number;
  space: TerrainSpace;
  name?: string;
  anchor?: [number, number];
}

export function createDefaultTerrainDocument(): TerrainDocument {
  return { schema: 1, nextId: 1, objects: [], layers: [] };
}

export function isValidTerrainDocument(value: unknown): value is TerrainDocument {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    v.schema === 1 &&
    typeof v.nextId === 'number' &&
    Number.isSafeInteger(v.nextId) &&
    v.nextId >= 1 &&
    Array.isArray(v.objects) &&
    Array.isArray(v.layers)
  );
}

/**
 * Continuous gestures use one brush action. Older callers without samples
 * retain the explicit preview-and-commit straight stroke.
 * When `space` is `object`, stroke endpoints are stored relative to `anchor` (`object.start`).
 */
export function buildBrushTerrainAction(
  tool: TerrainBrushTool,
  stroke: TerrainStrokeInput,
  opts: BrushActionOptions,
): TerrainAction {
  const rel = (pt: [number, number]): [number, number] =>
    opts.space.kind === 'object' && opts.anchor
      ? [Number((pt[0] - opts.anchor[0]).toFixed(2)), Number((pt[1] - opts.anchor[1]).toFixed(2))]
      : [Number(pt[0].toFixed(2)), Number(pt[1].toFixed(2))];

  const start = rel(stroke.start);
  const end = rel(stroke.end);
  const labelMap: Record<TerrainBrushTool, string> = {
    raise: '抬高笔触',
    lower: '降低笔触',
    flatten: '定高笔触',
    smooth: '平滑笔触',
  };
  let blend: TerrainBlend;
  if (tool === 'raise') blend = { mode: 'offset', amount: 2 };
  else if (tool === 'lower') blend = { mode: 'offset', amount: -2 };
  else if (tool === 'flatten') blend = { mode: 'set', target: opts.flattenTarget };
  else blend = { mode: 'smooth', kernel_radius: 2, iterations: 1 };

  const common = {
    name: opts.name?.trim() || labelMap[tool],
    radius: Math.max(0.5, Math.min(32, opts.radius)),
    strength: Math.max(0.05, Math.min(1, opts.strength)),
    falloff: opts.falloff,
    blend,
    space: opts.space,
  };
  if (!stroke.samples) return { op: 'addStroke', start, end, ...common };
  if (opts.space.kind === 'object' && !opts.anchor) throw new Error('笔触绑定的山脊不存在');
  if (!validSamples(stroke.samples)) throw new Error('一笔需要 1 至 4096 个有效采样点');
  const samples = stroke.samples.map(rel);
  if (!samePoint(samples[0]!, start) || !samePoint(samples.at(-1)!, end))
    throw new Error('笔触首尾与采样不一致');
  return { op: 'brush', samples, ...common };
}

function samePoint(a: [number, number], b: [number, number]) {
  return a[0] === b[0] && a[1] === b[1];
}
function validSamples(points: [number, number][]) {
  return (
    Array.isArray(points) &&
    points.length > 0 &&
    points.length <= 4096 &&
    points.every(
      (p) =>
        Array.isArray(p) &&
        p.length === 2 &&
        p.every((v) => Number.isFinite(v) && Math.abs(v) <= 60_000_000),
    )
  );
}

export interface WebTerrainSnapshot {
  doc: TerrainDocument;
  revision: number;
  pending: number;
  undo: boolean;
  redo: boolean;
  dirty: boolean;
  protectedBox: [[number, number, number], [number, number, number]] | null;
}

function cloneDoc(doc: TerrainDocument): TerrainDocument {
  return JSON.parse(JSON.stringify(doc)) as TerrainDocument;
}

function estimateTouchedCells(
  start: [number, number],
  end: [number, number],
  radius: number,
): number {
  const dx = end[0] - start[0];
  const dz = end[1] - start[1];
  const len = Math.hypot(dx, dz);
  return Math.max(1, Math.round(Math.PI * radius * radius + len * radius * 2));
}

function rectsOverlap(
  aMin: [number, number],
  aMax: [number, number],
  bMin: [number, number],
  bMax: [number, number],
): boolean {
  return aMin[0] <= bMax[0] && aMax[0] >= bMin[0] && aMin[1] <= bMax[1] && aMax[1] >= bMin[1];
}

function validateName(name: string): string {
  const t = name.trim();
  if (!t || t.length > 96) throw new Error('名称须为 1–96 个字符');
  return t;
}

export interface TerrainPlacementDefaults {
  center: [number, number];
  ridgeStart: [number, number];
  ridgeEnd: [number, number];
  ridgeTargetY: number;
  suggestedFlattenY: number;
}

export function computeDefaultTerrainPlacement(
  bounds?: { min: [number, number, number]; max: [number, number, number] },
  flattenTarget = 66,
): TerrainPlacementDefaults {
  if (!bounds) {
    return {
      center: [0, 0],
      ridgeStart: [-8, -2],
      ridgeEnd: [8, 2],
      ridgeTargetY: flattenTarget + 8,
      suggestedFlattenY: flattenTarget,
    };
  }
  const { min, max } = bounds;
  const cx = Math.round((min[0] + max[0]) / 2) || 0;
  const cz = Math.round((min[2] + max[2]) / 2) || 0;
  const spanX = Math.max(0, max[0] - min[0]);
  const spanZ = Math.max(0, max[2] - min[2]);
  const halfX = Math.min(8, Math.max(1, Math.floor(spanX / 4)));
  const halfZ = Math.min(2, Math.max(0, Math.floor(spanZ / 4)));
  const suggestedFlattenY =
    flattenTarget < min[1] || flattenTarget > max[1]
      ? Math.min(max[1] - 2, Math.max(min[1], min[1] + 6))
      : flattenTarget;
  const ridgeTargetY =
    max[1] - min[1] < 2
      ? Math.min(max[1], Math.max(min[1], flattenTarget))
      : Math.min(max[1] - 1, Math.max(min[1] + 1, flattenTarget + 8));
  return {
    center: [cx, cz],
    ridgeStart: [cx - halfX, cz - halfZ],
    ridgeEnd: [cx + halfX, cz + halfZ],
    ridgeTargetY,
    suggestedFlattenY,
  };
}

/**
 * Pure TypeScript simulation session used ONLY in Web demo mode (when Tauri Rust IPC is unavailable).
 * Explicitly mirrors `crates/session/src/editing/terrain.rs` semantics for interactive preview,
 * Esc cancellation, undo/redo, lock enforcement, and protected-zone conflict rejection.
 */
export class WebTerrainSession {
  private doc: TerrainDocument = createDefaultTerrainDocument();
  private history: TerrainDocument[] = [createDefaultTerrainDocument()];
  private cursor = 0;
  private revision = 0;
  private savedRevision = 0;
  private pendingDoc: TerrainDocument | null = null;
  private pendingCells = 0;
  private protectedBox: [[number, number, number], [number, number, number]] | null = null;

  snapshot(): WebTerrainSnapshot {
    const active = this.pendingDoc ?? this.doc;
    return {
      doc: cloneDoc(active),
      revision: this.revision,
      pending: this.pendingDoc ? this.pendingCells : 0,
      undo: this.cursor > 0,
      redo: this.cursor < this.history.length - 1,
      dirty: this.revision !== this.savedRevision,
      protectedBox: this.protectedBox,
    };
  }

  setProtectedBox(box: [[number, number, number], [number, number, number]] | null): void {
    this.protectedBox = box;
  }

  private assertNotProtected(start: [number, number], end: [number, number], radius: number): void {
    if (!this.protectedBox) return;
    const [pMin, pMax] = this.protectedBox;
    const aMin: [number, number] = [
      Math.min(start[0], end[0]) - radius,
      Math.min(start[1], end[1]) - radius,
    ];
    const aMax: [number, number] = [
      Math.max(start[0], end[0]) + radius,
      Math.max(start[1], end[1]) + radius,
    ];
    if (rectsOverlap(aMin, aMax, [pMin[0], pMin[2]], [pMax[0], pMax[2]])) {
      throw new Error('修改涉及受保护方块，整笔操作已取消');
    }
  }

  private resolveAbsolute(
    doc: TerrainDocument,
    start: [number, number],
    end: [number, number],
    space: TerrainSpace,
  ): [[number, number], [number, number]] {
    if (space.kind === 'world') return [start, end];
    const obj = doc.objects.find((o) => o.id === space.object_id);
    if (!obj) throw new Error('对象空间笔触引用的地形对象不存在');
    return [
      [start[0] + obj.start[0], start[1] + obj.start[1]],
      [end[0] + obj.start[0], end[1] + obj.start[1]],
    ];
  }

  apply(action: TerrainAction): WebTerrainSnapshot {
    if (this.pendingDoc) {
      throw new Error('请先应用或取消当前预览');
    }
    const next = cloneDoc(this.doc);
    let metadataOnly = false;
    let touched = 0;

    switch (action.op) {
      case 'putArea':
      case 'deleteArea':
      case 'tree':
      case 'retainTree':
      case 'moveTree':
      case 'forestBrush':
      case 'supports':
        throw new Error('请使用桌面地形会话预览当前世界的生态区域');
      case 'addObject': {
        if (action.blend.mode === 'smooth') throw new Error('地形对象不支持平滑滤镜');
        const id = next.nextId++;
        next.objects.push({
          id,
          name: validateName(action.name),
          start: [...action.start],
          end: [...action.end],
          radius: action.radius,
          strength: action.strength,
          falloff: action.falloff,
          blend: action.blend,
          enabled: true,
          hidden: false,
          locked: false,
        });
        this.assertNotProtected(action.start, action.end, action.radius);
        touched = estimateTouchedCells(action.start, action.end, action.radius);
        break;
      }
      case 'moveObject': {
        const obj = next.objects.find((o) => o.id === action.id);
        if (!obj) throw new Error('未找到目标地形对象');
        if (obj.locked) throw new Error('地形对象已锁定，请先解锁再编辑');
        const oldStart: [number, number] = [...obj.start];
        const oldEnd: [number, number] = [...obj.end];
        obj.start = [obj.start[0] + action.delta[0], obj.start[1] + action.delta[1]];
        obj.end = [obj.end[0] + action.delta[0], obj.end[1] + action.delta[1]];
        this.assertNotProtected(oldStart, oldEnd, obj.radius);
        this.assertNotProtected(obj.start, obj.end, obj.radius);
        touched =
          estimateTouchedCells(oldStart, oldEnd, obj.radius) +
          estimateTouchedCells(obj.start, obj.end, obj.radius);
        break;
      }
      case 'updateObject': {
        const obj = next.objects.find((o) => o.id === action.id);
        if (!obj) throw new Error('未找到目标地形对象');
        if (obj.locked) throw new Error('地形对象已锁定，请先解锁再编辑');
        if (action.name != null) obj.name = validateName(action.name);
        if (action.start != null) obj.start = [...action.start];
        if (action.end != null) obj.end = [...action.end];
        if (action.radius != null) obj.radius = action.radius;
        if (action.strength != null) obj.strength = action.strength;
        if (action.falloff != null) obj.falloff = action.falloff;
        if (action.blend != null) obj.blend = action.blend;
        if (action.enabled != null) obj.enabled = action.enabled;
        if (action.hidden != null) obj.hidden = action.hidden;
        if (
          action.name != null &&
          action.start == null &&
          action.end == null &&
          action.radius == null &&
          action.strength == null &&
          action.falloff == null &&
          action.blend == null &&
          action.enabled == null &&
          action.hidden == null
        ) {
          metadataOnly = true;
        } else {
          this.assertNotProtected(obj.start, obj.end, obj.radius);
          touched = estimateTouchedCells(obj.start, obj.end, obj.radius);
        }
        break;
      }
      case 'deleteObject': {
        const idx = next.objects.findIndex((o) => o.id === action.id);
        if (idx < 0) throw new Error('未找到目标地形对象');
        const obj = next.objects[idx]!;
        if (obj.locked) throw new Error('地形对象已锁定，请先解锁再编辑');
        const attached = next.layers.filter(
          (l) => l.space.kind === 'object' && l.space.object_id === obj.id,
        );
        if (attached.some((l) => l.locked)) {
          throw new Error('仍有锁定的附着笔触，请先解锁');
        }
        if (action.detach_to_world) {
          for (const l of attached) {
            l.start = [l.start[0] + obj.start[0], l.start[1] + obj.start[1]];
            l.end = [l.end[0] + obj.start[0], l.end[1] + obj.start[1]];
            if (l.samples)
              l.samples = l.samples.map(([x, z]) => [x + obj.start[0], z + obj.start[1]]);
            l.space = { kind: 'world' };
          }
        } else {
          next.layers = next.layers.filter(
            (l) => !(l.space.kind === 'object' && l.space.object_id === obj.id),
          );
        }
        next.objects.splice(idx, 1);
        touched = estimateTouchedCells(obj.start, obj.end, obj.radius);
        break;
      }
      case 'brush':
      case 'addStroke': {
        const points = action.op === 'brush' ? action.samples : [action.start, action.end];
        if (!validSamples(points)) throw new Error('一笔需要 1 至 4096 个有效采样点');
        for (let i = 0; i < points.length; i++) {
          const [a, b] = this.resolveAbsolute(
            next,
            points[Math.max(0, i - 1)]!,
            points[i]!,
            action.space,
          );
          this.assertNotProtected(a, b, action.radius);
          if (i === 0) touched = estimateTouchedCells(a, b, action.radius);
          else touched += Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2 * action.radius);
        }
        const id = next.nextId++;
        next.layers.push({
          id,
          name: validateName(action.name),
          start: [...points[0]!],
          end: [...points.at(-1)!],
          ...(action.op === 'brush' ? { samples: structuredClone(points) } : {}),
          radius: action.radius,
          strength: action.strength,
          falloff: action.falloff,
          blend: action.blend,
          space: action.space,
          enabled: true,
          hidden: false,
          locked: false,
        });
        break;
      }
      case 'updateStroke': {
        const layer = next.layers.find((l) => l.id === action.id);
        if (!layer) throw new Error('未找到目标地形笔触');
        if (layer.locked) throw new Error('地形笔触已锁定，请先解锁再编辑');
        if (action.name != null) layer.name = validateName(action.name);
        if (action.start && action.end && layer.samples) {
          const end = action.end;
          const delta = [
            action.start[0] - layer.start[0],
            action.start[1] - layer.start[1],
          ] as const;
          if (([0, 1] as const).every((i) => Math.abs(layer.end[i] + delta[i] - end[i]) < 1e-7)) {
            layer.samples = layer.samples.map(([x, z]) => [x + delta[0], z + delta[1]]);
          }
        }
        if (action.start != null) layer.start = [...action.start];
        if (action.end != null) layer.end = [...action.end];
        if (layer.samples) {
          if (layer.samples.length === 1 && !samePoint(layer.start, layer.end))
            layer.samples.push(layer.end);
          layer.samples[0] = layer.start;
          layer.samples[layer.samples.length - 1] = layer.end;
        }
        if (action.radius != null) layer.radius = action.radius;
        if (action.strength != null) layer.strength = action.strength;
        if (action.falloff != null) layer.falloff = action.falloff;
        if (action.blend != null) layer.blend = action.blend;
        if (action.space != null) layer.space = action.space;
        if (action.enabled != null) layer.enabled = action.enabled;
        if (action.hidden != null) layer.hidden = action.hidden;
        if (
          action.name != null &&
          action.start == null &&
          action.end == null &&
          action.radius == null &&
          action.strength == null &&
          action.falloff == null &&
          action.blend == null &&
          action.space == null &&
          action.enabled == null &&
          action.hidden == null
        ) {
          metadataOnly = true;
        } else {
          const [absStart, absEnd] = this.resolveAbsolute(
            next,
            layer.start,
            layer.end,
            layer.space,
          );
          this.assertNotProtected(absStart, absEnd, layer.radius);
          touched = estimateTouchedCells(absStart, absEnd, layer.radius);
        }
        break;
      }
      case 'reorderStroke': {
        const idx = next.layers.findIndex((l) => l.id === action.id);
        if (idx < 0) throw new Error('未找到目标地形笔触');
        const clamped = Math.max(0, Math.min(next.layers.length - 1, action.to_index));
        const [item] = next.layers.splice(idx, 1);
        next.layers.splice(clamped, 0, item!);
        touched = estimateTouchedCells(item!.start, item!.end, item!.radius);
        break;
      }
      case 'deleteStroke': {
        const idx = next.layers.findIndex((l) => l.id === action.id);
        if (idx < 0) throw new Error('未找到目标地形笔触');
        const layer = next.layers[idx]!;
        if (layer.locked) throw new Error('地形笔触已锁定，请先解锁再编辑');
        next.layers.splice(idx, 1);
        touched = estimateTouchedCells(layer.start, layer.end, layer.radius);
        break;
      }
      case 'setLock': {
        if (action.target.kind === 'object') {
          const obj = next.objects.find((o) => o.id === action.target.id);
          if (!obj) throw new Error('未找到目标地形对象');
          obj.locked = action.locked;
        } else {
          const layer = next.layers.find((l) => l.id === action.target.id);
          if (!layer) throw new Error('未找到目标地形笔触');
          layer.locked = action.locked;
        }
        metadataOnly = true;
        break;
      }
    }

    if (metadataOnly) {
      if (JSON.stringify(next) !== JSON.stringify(this.doc)) {
        this.doc = next;
        this.history = this.history.slice(0, this.cursor + 1);
        this.history.push(cloneDoc(this.doc));
        this.cursor += 1;
        this.revision += 1;
      }
      return this.snapshot();
    }
    this.pendingDoc = next;
    this.pendingCells = touched;
    return this.snapshot();
  }

  commit(): WebTerrainSnapshot {
    if (!this.pendingDoc) throw new Error('没有可应用的预览');
    this.doc = this.pendingDoc;
    this.pendingDoc = null;
    this.pendingCells = 0;
    this.history = this.history.slice(0, this.cursor + 1);
    this.history.push(cloneDoc(this.doc));
    this.cursor += 1;
    this.revision += 1;
    return this.snapshot();
  }

  cancel(): WebTerrainSnapshot {
    this.pendingDoc = null;
    this.pendingCells = 0;
    return this.snapshot();
  }

  undo(): WebTerrainSnapshot {
    if (this.cursor === 0) throw new Error('没有可撤销的操作');
    this.cursor -= 1;
    this.doc = cloneDoc(this.history[this.cursor]!);
    this.revision += 1;
    return this.snapshot();
  }

  redo(): WebTerrainSnapshot {
    if (this.cursor >= this.history.length - 1) throw new Error('没有可重做的操作');
    this.cursor += 1;
    this.doc = cloneDoc(this.history[this.cursor]!);
    this.revision += 1;
    return this.snapshot();
  }
}
