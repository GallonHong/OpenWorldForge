import type {
  ExtractionReceipt,
  LibraryAssetEntry,
  LibraryVersionInfo,
  LibraryVersionRef,
} from './types';

export type Prepared = {
  entry: LibraryAssetEntry;
  version: LibraryVersionInfo;
  raw: Uint8Array;
};

/** An empty owner list is permanent. Restoring the asset never re-enables the request. */
export interface Operation extends ExtractionReceipt {
  batches: string[];
  format: LibraryVersionInfo['format'];
  archived?: LibraryAssetEntry;
}

export function extractionKey(key: string) {
  if (typeof key !== 'string' || !key.trim() || key.length > 512 || /[\x00-\x1f\x7f]/.test(key))
    throw new Error('提取批次或操作标识无效');
  return key;
}

export function reference({ assetId, version }: LibraryVersionRef): LibraryVersionRef {
  return { assetId, version };
}

export function receipt(op: Operation): ExtractionReceipt {
  return { ...reference(op), opId: op.opId };
}

export function attach(
  batchId: string,
  opId: string,
  input: Prepared,
  old?: Operation,
  existing?: LibraryAssetEntry,
  stored?: Uint8Array,
): Operation {
  if (!old)
    return { opId, ...reference(input.version), batches: [batchId], format: input.version.format };
  if (!old.batches.length) throw new Error('提取操作已撤回，不能重放');
  if (existing?.extractionOp !== opId || !existing.versions.includes(old.version) || !stored)
    throw new Error('已入库的素材已移除或损坏，不能自动重新添加');
  // Compare exact bytes even where the library uses its fallback digest.
  if (
    old.format !== input.version.format ||
    stored.length !== input.raw.length ||
    !stored.every((v, i) => v === input.raw[i])
  )
    throw new Error('同一提取操作的内容发生变化，请使用新的操作标识');
  if (old.batches.includes(batchId)) return old;
  return { ...old, batches: [...old.batches, batchId] };
}

export function release(op: Operation, batchId: string, entry?: LibraryAssetEntry): Operation {
  const batches = op.batches.filter((id) => id !== batchId);
  const archive =
    !batches.length &&
    entry?.extractionOp === op.opId &&
    !entry.revision &&
    entry.lastUsedAt === undefined &&
    entry.latestVersion === op.version &&
    entry.versions.length === 1 &&
    entry.versions[0] === op.version;
  return { ...op, batches, ...(archive ? { archived: entry } : {}) };
}

export function restore(op?: Operation): LibraryAssetEntry {
  if (!op?.archived || op.batches.length) throw new Error('该提取操作没有可恢复的归档');
  return { ...op.archived, revision: 1 };
}
