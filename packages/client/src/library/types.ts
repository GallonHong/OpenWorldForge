import { MAX_ASSET_FILE_BYTES, type AssetMeta } from '../assets';
import type { XYZ } from '../voxels';

export const LIBRARY_SCHEMA_VERSION = 1;
export const MAX_LIBRARY_NAME_CHARS = 128;
export const MAX_LIBRARY_TAGS = 32;
export const MAX_LIBRARY_TAG_CHARS = 48;
export const MAX_LIBRARY_THUMBNAIL_BYTES = 512 * 1024;
export const ASSET_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export type LibraryFormat = AssetMeta['format'];
export type LibraryPlatform = AssetMeta['platform'];

/**
 * Shared logical metadata record matching `.agents/contracts/P1-13.md` v1.
 * Never carries absolute paths, transient OWS1 frames, cache IDs, or preview tokens.
 */
export interface LibraryAssetRecord {
  schema: 1;
  assetId: string;
  version: number;
  name: string;
  format: LibraryFormat;
  platform: LibraryPlatform;
  bytes: number;
  favorite: boolean;
  tags: string[];
  updatedAt: number;
}

/** Exact immutable version reference. Missing versions must never fall back to latest. */
export interface LibraryVersionRef {
  assetId: string;
  version: number;
}

/** Read-only hints from an owf-part-v1 source, never a verified entrance. */
export interface PartSource {
  id: string;
  sourceFormat: 'schem' | 'litematic' | 'nbt';
  frontAxis: '+X' | '-X' | '+Z' | '-Z' | 'unknown';
  entryPoint: null;
  role: string;
  bucket: string;
  quality: number;
  issues: string[];
}

/** A manually picked threshold on the original blueprint, not a passability check. */
export interface EntranceMark {
  local: XYZ;
  face: '+X' | '-X' | '+Z' | '-Z';
}
export interface LibraryVersionInfo {
  entrance?: EntranceMark;
  /** Confirmed local surface labels in Sponge y,z,x order. Never changes the source blob. */
  facade?: string;
  part?: PartSource;
  assetId: string;
  version: number;
  fileName: string;
  format: LibraryFormat;
  platform: LibraryPlatform;
  bytes: number;
  digest: string;
  createdAt: number;
  size?: XYZ;
  blockCount?: number;
  entityCount?: number;
}

export interface LibraryAssetEntry {
  /** Local compare-and-swap counter. Older records start at zero. Not a content version. */
  revision?: number;
  /** Local provenance, never part of the exchange record. */
  extractionOp?: string;
  assetId: string;
  name: string;
  latestVersion: number;
  versions: number[];
  format: LibraryFormat;
  platform: LibraryPlatform;
  bytes: number;
  favorite: boolean;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
  size?: XYZ;
}

export interface LibraryAssetDetail {
  entry: LibraryAssetEntry;
  version: LibraryVersionInfo;
  record: LibraryAssetRecord;
}

export interface LibraryThumbnail {
  assetId: string;
  version: number;
  mimeType: string;
  data: Uint8Array;
  createdAt: number;
}

export interface LibraryQuery {
  view?: 'all' | 'recent' | 'favorites';
  search?: string;
  tag?: string;
  format?: LibraryFormat;
  platform?: LibraryPlatform;
  offset?: number;
  limit?: number;
}

export interface LibraryPage {
  items: LibraryAssetEntry[];
  total: number;
  offset: number;
  limit: number;
}

export interface LibraryAddInput {
  part?: PartSource;
  name: string;
  bytes: Uint8Array;
  displayName?: string;
  tags?: readonly string[];
  favorite?: boolean;
}

export interface LibraryBatchFailure {
  name: string;
  reason: string;
}

export interface LibraryBatchResult {
  added: LibraryAssetDetail[];
  failed: LibraryBatchFailure[];
}

export interface ExtractionReceipt extends LibraryVersionRef {
  opId: string;
}
export type ExtractionUndo = { removed: number; preserved: number };

export function platformForFormat(format: LibraryFormat): LibraryPlatform {
  return format === 'mcstructure' ? 'bedrock' : 'java';
}

export function formatFromFileName(fileName: string): LibraryFormat | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.schem')) return 'schem';
  if (lower.endsWith('.nbt')) return 'nbt';
  if (lower.endsWith('.litematic')) return 'litematic';
  if (lower.endsWith('.mcstructure')) return 'mcstructure';
  return null;
}

export function validateAssetId(assetId: string): string {
  if (!ASSET_ID_PATTERN.test(assetId)) {
    throw new Error('素材标识无效（需为 1–128 个 ASCII 字母、数字、下划线或短横线）');
  }
  return assetId;
}

export function validateVersion(version: number): number {
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error('素材版本号必须为正安全整数');
  }
  return version;
}

export function validateDisplayName(raw: string): string {
  const trimmed = raw.trim();
  const len = Array.from(trimmed).length;
  if (!trimmed || len > MAX_LIBRARY_NAME_CHARS) {
    throw new Error(`素材显示名须为 1–${MAX_LIBRARY_NAME_CHARS} 个字符`);
  }
  return trimmed;
}

export function validateTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const t = raw.trim();
    const len = Array.from(t).length;
    if (!t || len > MAX_LIBRARY_TAG_CHARS) {
      throw new Error(`标签须为非空字符串且不超过 ${MAX_LIBRARY_TAG_CHARS} 个字符`);
    }
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length > MAX_LIBRARY_TAGS) {
      throw new Error(`单个素材最多支持 ${MAX_LIBRARY_TAGS} 个标签`);
    }
  }
  return out;
}

export function validateFileBytes(bytes: number): number {
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_ASSET_FILE_BYTES) {
    throw new Error('素材原文件大小须在 1 字节至 16 MiB 之间');
  }
  return bytes;
}

export function validateTimestamp(ts: number): number {
  if (!Number.isSafeInteger(ts) || ts < 0) {
    throw new Error('时间戳必须为非负安全整数');
  }
  return ts;
}

export function validateVersionRef(ref: LibraryVersionRef): LibraryVersionRef {
  return {
    assetId: validateAssetId(ref.assetId),
    version: validateVersion(ref.version),
  };
}

export function validateContractRecord(value: unknown): LibraryAssetRecord {
  if (!value || typeof value !== 'object') {
    throw new Error('素材记录必须是对象');
  }
  const r = value as Record<string, unknown>;
  if (r.schema !== LIBRARY_SCHEMA_VERSION) {
    throw new Error('不支持的素材记录 schema 版本');
  }
  if (typeof r.assetId !== 'string') throw new Error('缺少 assetId');
  const assetId = validateAssetId(r.assetId);
  if (typeof r.version !== 'number') throw new Error('缺少 version');
  const version = validateVersion(r.version);
  if (typeof r.name !== 'string') throw new Error('缺少 name');
  const name = validateDisplayName(r.name);
  if (
    r.format !== 'schem' &&
    r.format !== 'nbt' &&
    r.format !== 'litematic' &&
    r.format !== 'mcstructure'
  ) {
    throw new Error('不支持的素材格式');
  }
  const expectedPlatform = platformForFormat(r.format);
  if (r.platform !== expectedPlatform) {
    throw new Error('素材格式与平台不匹配');
  }
  if (typeof r.bytes !== 'number') throw new Error('缺少 bytes');
  const bytes = validateFileBytes(r.bytes);
  if (typeof r.favorite !== 'boolean') throw new Error('favorite 必须为布尔值');
  if (!Array.isArray(r.tags) || r.tags.some((t) => typeof t !== 'string')) {
    throw new Error('tags 必须为字符串数组');
  }
  const rawTags = r.tags as string[];
  const trimmedTags = rawTags.map((t) => t.trim());
  if (new Set(trimmedTags).size !== trimmedTags.length) {
    throw new Error('tags 不允许重复');
  }
  const tags = validateTags(trimmedTags);
  if (typeof r.updatedAt !== 'number') throw new Error('缺少 updatedAt');
  const updatedAt = validateTimestamp(r.updatedAt);

  return {
    schema: 1,
    assetId,
    version,
    name,
    format: r.format,
    platform: expectedPlatform,
    bytes,
    favorite: r.favorite,
    tags,
    updatedAt,
  };
}
