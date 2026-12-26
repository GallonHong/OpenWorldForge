// 7-level precedence resolver (`locked > instance > road > district > world > variant > master`)
// and cancellable preview session for P1-18 road styles.
import { ROLE_LABELS, STYLE_PRESETS } from './presets';
import {
  FIELD_PRECEDENCE,
  MATERIAL_ROLES,
  type FieldPrecedence,
  type MaterialRole,
  type ResolutionTrailEntry,
  type ResolvedRoleField,
  type RoleLayerOverrides,
  type RoleValue,
  type StyleEditPreview,
  type StyleLayerStack,
  type StylePreset,
  type StylePresetId,
  type StyleResolutionResult,
} from './types';

export const PRECEDENCE_LABELS: Readonly<Record<FieldPrecedence, string>> = Object.freeze({
  locked: '锁定',
  instance: '实例',
  road: '道路',
  district: '街区',
  world: '世界',
  variant: '变体',
  master: '母版',
});

function cloneLayers(layers: StyleLayerStack): StyleLayerStack {
  const out: StyleLayerStack = {};
  for (const level of FIELD_PRECEDENCE) {
    const src = layers[level];
    if (src) out[level] = { ...src };
  }
  return out;
}

/**
 * Resolve every material role strictly according to the P1-18 contract precedence:
 * `locked > instance > road > district > world > variant > master`.
 * Explicit `'none'` is a legal value that halts inheritance from lower layers.
 */
export function resolveRoadStyleFields(
  layers: StyleLayerStack,
  requiredRoles: readonly MaterialRole[] = MATERIAL_ROLES,
): StyleResolutionResult {
  const fields = {} as Record<MaterialRole, ResolvedRoleField>;
  const missingRoles: MaterialRole[] = [];
  const diagnostics: string[] = [];

  for (const role of MATERIAL_ROLES) {
    const trail: ResolutionTrailEntry[] = [];
    let winner: ResolutionTrailEntry | null = null;

    for (const level of FIELD_PRECEDENCE) {
      const value = layers[level]?.[role];
      if (value === undefined) continue;
      const entry: ResolutionTrailEntry = { source: level, value };
      trail.push(entry);
      if (!winner) winner = entry;
    }

    const isRequired = requiredRoles.includes(role);
    const missingMaterial = winner === null && isRequired;
    if (missingMaterial) {
      missingRoles.push(role);
      diagnostics.push(`材料缺失：用途「${ROLE_LABELS[role]}」(${role}) 在所有层级均未定义方块`);
    }

    fields[role] = {
      role,
      value: winner ? winner.value : null,
      source: winner ? winner.source : null,
      locked: winner?.source === 'locked',
      explicitNone: winner?.value === 'none',
      missingMaterial,
      trail,
    };
  }

  return {
    fields,
    missingRoles,
    ok: missingRoles.length === 0,
    diagnostics,
  };
}

/**
 * Build a fresh layer stack from world & optional road presets while preserving
 * lower/higher layers untouched (immutable — never pollutes source preset objects).
 */
export function presetRoles(presetId: StylePresetId | StylePreset): RoleLayerOverrides {
  const preset = typeof presetId === 'string' ? STYLE_PRESETS[presetId] : presetId;
  return { ...preset.roles };
}

/**
 * Immutable session for previewing, cancelling (zero write), locking, resetting, and applying
 * road style changes without ever mutating source presets or source road layers accidentally.
 */
export class RoadStyleSession {
  private committed: StyleLayerStack;
  private sourceRoadSnapshot: RoleLayerOverrides;
  private history: StyleLayerStack[];
  private cursor = 0;
  private revision = 0;
  private nextPreviewId = 1;
  private pending: StyleEditPreview | null = null;

  constructor(initialLayers: StyleLayerStack) {
    this.committed = cloneLayers(initialLayers);
    this.sourceRoadSnapshot = { ...(initialLayers.road ?? {}) };
    this.history = [cloneLayers(this.committed)];
  }

  getRevision(): number {
    return this.revision;
  }

  getPending(): StyleEditPreview | null {
    return this.pending;
  }

  getLayers(): StyleLayerStack {
    return cloneLayers(this.pending?.nextLayers ?? this.committed);
  }

  getSourceRoadSnapshot(): RoleLayerOverrides {
    return { ...this.sourceRoadSnapshot };
  }

  resolve(): StyleResolutionResult {
    return resolveRoadStyleFields(this.pending?.nextLayers ?? this.committed);
  }

  canUndo(): boolean {
    return this.cursor > 0 && this.pending === null;
  }

  canRedo(): boolean {
    return this.cursor < this.history.length - 1 && this.pending === null;
  }

  private stage(label: string, nextLayers: StyleLayerStack): StyleEditPreview {
    const before = resolveRoadStyleFields(this.committed);
    const after = resolveRoadStyleFields(nextLayers);
    const changedRoles = MATERIAL_ROLES.filter(
      (role) =>
        before.fields[role].value !== after.fields[role].value ||
        before.fields[role].source !== after.fields[role].source,
    );
    const preview: StyleEditPreview = {
      id: this.nextPreviewId++,
      label,
      nextLayers,
      changedRoles,
      resolution: after,
    };
    this.pending = preview;
    return preview;
  }

  previewPresetOnLayer(
    level: Exclude<FieldPrecedence, 'locked'>,
    preset: StylePresetId | StylePreset,
    label?: string,
  ): StyleEditPreview {
    const next = cloneLayers(this.committed);
    next[level] = presetRoles(preset);
    const presetName = typeof preset === 'string' ? STYLE_PRESETS[preset].name : preset.name;
    return this.stage(label ?? `将${PRECEDENCE_LABELS[level]}层切换为「${presetName}」`, next);
  }

  previewSetRole(
    level: FieldPrecedence,
    role: MaterialRole,
    value: RoleValue | undefined,
  ): StyleEditPreview {
    const next = cloneLayers(this.committed);
    const bucket: RoleLayerOverrides = { ...(next[level] ?? {}) };
    if (value === undefined) delete bucket[role];
    else bucket[role] = value;
    if (Object.keys(bucket).length === 0) delete next[level];
    else next[level] = bucket;
    const valLabel = value === undefined ? '恢复继承' : value === 'none' ? '显式无' : value;
    return this.stage(`${PRECEDENCE_LABELS[level]} · ${ROLE_LABELS[role]} → ${valLabel}`, next);
  }

  /**
   * Toggle lock on a specific role using its currently resolved value so locked lamps/parts stay pinned.
   */
  previewToggleLock(role: MaterialRole): StyleEditPreview {
    const current = resolveRoadStyleFields(this.committed).fields[role];
    if (current.locked) {
      return this.previewSetRole('locked', role, undefined);
    }
    return this.previewSetRole('locked', role, current.value ?? 'none');
  }

  commit(previewId?: number): StyleResolutionResult {
    if (!this.pending) throw new Error('没有可应用的风格预览');
    if (previewId !== undefined && this.pending.id !== previewId) {
      throw new Error('预览已过期，禁止提交');
    }
    this.committed = cloneLayers(this.pending.nextLayers);
    this.pending = null;
    this.history = this.history.slice(0, this.cursor + 1);
    this.history.push(cloneLayers(this.committed));
    this.cursor += 1;
    this.revision += 1;
    return resolveRoadStyleFields(this.committed);
  }

  cancel(): StyleResolutionResult {
    this.pending = null;
    return resolveRoadStyleFields(this.committed);
  }

  undo(): StyleResolutionResult {
    if (this.pending) throw new Error('请先应用或取消当前预览');
    if (this.cursor === 0) throw new Error('没有可撤销的操作');
    this.cursor -= 1;
    this.committed = cloneLayers(this.history[this.cursor]!);
    this.revision += 1;
    return resolveRoadStyleFields(this.committed);
  }

  redo(): StyleResolutionResult {
    if (this.pending) throw new Error('请先应用或取消当前预览');
    if (this.cursor >= this.history.length - 1) throw new Error('没有可重做的操作');
    this.cursor += 1;
    this.committed = cloneLayers(this.history[this.cursor]!);
    this.revision += 1;
    return resolveRoadStyleFields(this.committed);
  }
}
