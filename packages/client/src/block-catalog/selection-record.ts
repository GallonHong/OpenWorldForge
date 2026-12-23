// Canonical typed selection record validation & per-project 9-slot hotbar persistence.
import type {
  BlockCatalog,
  MaterialSelectionRecord,
  MaterialValidationResult,
  ProjectHotbarState,
  RestrictedReason,
} from './types';

export function canonicalIdentityKey(
  record: Pick<MaterialSelectionRecord, 'id' | 'properties'>,
): string {
  const keys = Object.keys(record.properties).sort();
  const suffix = keys.map((k) => `${k}=${String(record.properties[k])}`).join(',');
  return suffix ? `${record.id}[${suffix}]` : record.id;
}

export function validateMaterialSelection(
  catalog: BlockCatalog,
  record: MaterialSelectionRecord,
): MaterialValidationResult {
  const identityKey = canonicalIdentityKey(record);
  const entry = catalog.byPlatformId[record.platform].get(record.id);
  if (!entry) {
    return {
      ok: false,
      identityKey,
      allowedOps: [],
      restrictedReasons: ['unmapped_target'],
      message: `平台 ${record.platform} 不存在方块 ${record.id}`,
    };
  }

  const propDefs = new Map(entry.properties.map((p) => [p.name, p]));
  for (const [k, v] of Object.entries(record.properties)) {
    const def = propDefs.get(k);
    if (!def) {
      return {
        ok: false,
        identityKey,
        allowedOps: [],
        restrictedReasons: ['invalid_property'],
        message: `方块 ${record.id} 不支持属性 ${k}`,
      };
    }
    if (!def.allowedValues.includes(String(v))) {
      return {
        ok: false,
        identityKey,
        allowedOps: [],
        restrictedReasons: ['invalid_property'],
        message: `属性 ${k}=${String(v)} 不在合法范围 (${def.allowedValues.join(', ')})`,
      };
    }
  }

  const reasons: RestrictedReason[] = [...entry.restrictedReasons];
  const allowedOps: ('place' | 'fill' | 'replace' | 'export')[] = entry.writable
    ? reasons.includes('lossy_group')
      ? ['place', 'fill', 'replace']
      : ['place', 'fill', 'replace', 'export']
    : [];

  return {
    ok: entry.writable,
    identityKey,
    allowedOps,
    restrictedReasons: reasons,
    message: entry.writable
      ? reasons.length > 0
        ? `可放置，但存在跨平台限制：${reasons.join(', ')}`
        : '合法可写方块状态'
      : `受限方块（${reasons.join(', ')}），禁止批量写入`,
  };
}

export class ProjectHotbarStore {
  private readonly projects = new Map<string, ProjectHotbarState>();

  get(projectId: string): ProjectHotbarState {
    let state = this.projects.get(projectId);
    if (!state) {
      state = {
        projectId,
        slots: new Array<MaterialSelectionRecord | null>(9).fill(null),
        favorites: [],
        recent: [],
      };
      this.projects.set(projectId, state);
    }
    return state;
  }

  setSlot(
    projectId: string,
    slotIndex: number,
    record: MaterialSelectionRecord | null,
  ): ProjectHotbarState {
    if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex > 8) {
      throw new Error('九槽快捷栏索引必须为 0..8');
    }
    const cur = this.get(projectId);
    const slots = [...cur.slots];
    slots[slotIndex] = record;
    const recent = record
      ? [
          record,
          ...cur.recent.filter((r) => canonicalIdentityKey(r) !== canonicalIdentityKey(record)),
        ].slice(0, 12)
      : cur.recent;
    const next: ProjectHotbarState = { ...cur, slots, recent };
    this.projects.set(projectId, next);
    return next;
  }

  toggleFavorite(projectId: string, blockId: string): ProjectHotbarState {
    const cur = this.get(projectId);
    const set = new Set(cur.favorites);
    if (set.has(blockId)) set.delete(blockId);
    else set.add(blockId);
    const next: ProjectHotbarState = { ...cur, favorites: [...set].sort() };
    this.projects.set(projectId, next);
    return next;
  }

  serialize(): string {
    return JSON.stringify([...this.projects.entries()]);
  }

  static restore(serialized: string): ProjectHotbarStore {
    const store = new ProjectHotbarStore();
    const parsed = JSON.parse(serialized) as Array<[string, ProjectHotbarState]>;
    for (const [id, state] of parsed) {
      store.projects.set(id, state);
    }
    return store;
  }
}
