// Canonical typed selection record validation & per-project 9-slot hotbar persistence.
import type {
  BlockCatalog,
  MaterialAllowedOp,
  MaterialSelectionRecord,
  MaterialValidationOptions,
  MaterialValidationResult,
  ProjectHotbarState,
  CatalogBlockEntry,
  PropertyMap,
  PropertyValue,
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
  options: MaterialValidationOptions = {},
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

  // Validate property existence, value type, and allowed values.
  const propDefs = new Map(entry.properties.map((p) => [p.name, p]));
  for (const [k, v] of Object.entries(record.properties)) {
    const def = propDefs.get(k);
    if (!def) {
      return {
        ok: false,
        identityKey,
        allowedOps: ['sample'],
        restrictedReasons: ['invalid_property'],
        message: `方块 ${record.id} 不支持属性 ${k}`,
      };
    }
    const actualType =
      typeof v === 'boolean' ? 'boolean' : typeof v === 'number' ? 'number' : 'string';
    if (def.valueTypes && def.valueTypes.length > 0 && !def.valueTypes.includes(actualType)) {
      return {
        ok: false,
        identityKey,
        allowedOps: ['sample'],
        restrictedReasons: ['state_type_mismatch'],
        message: `属性 ${k} 类型不匹配：预期 ${def.valueTypes.join('|')}，实际为 ${actualType}`,
      };
    }
    if (!def.allowedValues.includes(v)) {
      return {
        ok: false,
        identityKey,
        allowedOps: ['sample'],
        restrictedReasons: ['invalid_property'],
        message: `属性 ${k}=${String(v)} 不在合法范围 (${def.allowedValues.join(', ')})`,
      };
    }
  }

  if (
    entry.properties.length !== Object.keys(record.properties).length ||
    (entry.nativeRows && !entry.nativeRows.some((row) => matchesRow(row, record.properties)))
  ) {
    return {
      ok: false,
      identityKey,
      allowedOps: ['sample'],
      restrictedReasons: ['invalid_property'],
      message: `方块 ${record.id} 缺少属性或属性组合不在对应版本的方块目录中`,
    };
  }
  const reasons: RestrictedReason[] = [...entry.restrictedReasons];
  const supportedVersions = catalog.supportedVersions?.[record.platform] ?? [];
  const versionOk = Boolean(record.version) && supportedVersions.includes(record.version);
  if (!versionOk) {
    reasons.push('unsupported_version');
    return {
      ok: false,
      identityKey,
      allowedOps: ['sample'],
      restrictedReasons: [...new Set(reasons)],
      message: `版本 ${record.version || '(空)'} 不在 ${record.platform} 已证明支持范围 (${supportedVersions.join(', ')})，仅允许取样`,
    };
  }

  if (record.targetFormat !== 'schem' && record.targetFormat !== 'mcstructure') {
    reasons.push('unsupported_target_format');
    return {
      ok: false,
      identityKey,
      allowedOps: ['sample', 'place', 'fill', 'replace'],
      restrictedReasons: [...new Set(reasons)],
      message: `不支持的目标格式 ${String(record.targetFormat)}`,
    };
  }

  if (!entry.writable) {
    return {
      ok: false,
      identityKey,
      allowedOps: ['sample'],
      restrictedReasons: [...new Set(reasons)],
      message: `受限方块（${reasons.join(', ')}），禁止批量写入`,
    };
  }

  const isSamePlatform =
    (record.platform === 'java' && record.targetFormat === 'schem') ||
    (record.platform === 'bedrock' && record.targetFormat === 'mcstructure');

  const allowedOps: MaterialAllowedOp[] = ['sample', 'place', 'fill', 'replace'];
  if (isSamePlatform) {
    if (!reasons.includes('lossy_group')) {
      allowedOps.push('export');
    }
    return {
      ok: true,
      identityKey,
      allowedOps,
      restrictedReasons: [...new Set(reasons)],
      message:
        reasons.length > 0
          ? `同版可放置，但存在限制：${reasons.join(', ')}`
          : '合法同版可写与可导出方块状态',
    };
  }

  // Cross-platform export requires reliable mapping + explicit opt-in capability; Rust remains authoritative.
  const canMapCrossPlatform =
    record.platform === 'java' &&
    record.targetFormat === 'mcstructure' &&
    entry.hasCrossPlatformMapping === true &&
    !reasons.includes('unmapped_target') &&
    !reasons.includes('lossy_group');

  if (canMapCrossPlatform && options.allowCrossPlatformExport === true) {
    allowedOps.push('export');
    return {
      ok: true,
      identityKey,
      allowedOps,
      restrictedReasons: [...new Set(reasons)],
      message: '已显式授权跨平台导出提示（最终映射与写入校验归 Rust）',
    };
  }

  reasons.push('cross_platform_unverified');
  return {
    ok: false,
    identityKey,
    allowedOps,
    restrictedReasons: [...new Set(reasons)],
    message: `跨平台导出受限（${record.platform} → ${record.targetFormat}），需可靠映射与显式授权，且最终校验归 Rust`,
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
function matchesRow(row: PropertyMap, properties: PropertyMap): boolean {
  return (
    Object.keys(row).length === Object.keys(properties).length &&
    Object.keys(row).every((k) => row[k] === properties[k])
  );
}

export function typedValues(entry: CatalogBlockEntry, name: string): readonly PropertyValue[] {
  return entry.properties.find((p) => p.name === name)?.allowedValues ?? [];
}

export function recordForEntry(entry: CatalogBlockEntry, query = ''): MaterialSelectionRecord {
  const q = query.trim().toLowerCase();
  const variant = q
    ? (entry.variants?.find((v) => v.terms.includes(q)) ??
      entry.variants?.find((v) => v.terms.some((t) => t.includes(q))))
    : undefined;
  const properties =
    variant?.row ?? Object.fromEntries(entry.properties.map((p) => [p.name, p.defaultValue]));
  const java = entry.platform === 'java';
  return {
    platform: entry.platform,
    id: entry.id,
    version: java ? '1.20.1' : '1.20.0',
    targetFormat: java ? 'schem' : 'mcstructure',
    properties: { ...properties },
  };
}

export function displayName(entry: CatalogBlockEntry, properties: PropertyMap): string {
  return entry.variants?.find((v) => v.row[v.key] === properties[v.key])?.label ?? entry.zhName;
}

/** Change a known state only. For coupled domains keep the most other values, breaking ties in palette order. */
export function changeProperty(
  entry: CatalogBlockEntry,
  record: MaterialSelectionRecord,
  name: string,
  value: PropertyValue,
): MaterialSelectionRecord | undefined {
  if (
    entry.id !== record.id ||
    record.platform !== entry.platform ||
    !typedValues(entry, name).includes(value)
  )
    return;
  const old = record.properties;
  if (Object.keys(old).length !== entry.properties.length) return;
  if (entry.nativeRows) {
    if (!entry.nativeRows.some((row) => matchesRow(row, old))) return;
    let best: PropertyMap | undefined;
    let min = Infinity;
    for (const row of entry.nativeRows) {
      if (row[name] !== value) continue;
      const delta = entry.properties.filter((p) => row[p.name] !== old[p.name]).length;
      if (delta < min) {
        min = delta;
        best = row;
      }
    }
    return best && { ...record, properties: { ...best } };
  }
  if (Object.entries(old).some(([key, v]) => !typedValues(entry, key).includes(v))) return;
  return { ...record, properties: { ...old, [name]: value } };
}
