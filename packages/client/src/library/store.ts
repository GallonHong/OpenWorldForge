import { assetInput, type AssetPayload } from '../assets';
import { read as readNbt, type CompoundTag } from 'nbtify';
import {
  attach,
  extractionKey,
  receipt,
  reference,
  release,
  restore,
  type Operation,
  type Prepared,
} from './extracted';
import type { XYZ } from '../voxels';
import { importLibraryBatch, readOwfPart } from './owf-part';
import {
  formatFromFileName,
  MAX_LIBRARY_THUMBNAIL_BYTES,
  platformForFormat,
  validateAssetId,
  validateContractRecord,
  validateDisplayName,
  validateFileBytes,
  validateTags,
  validateTimestamp,
  validateVersionRef,
  type LibraryAddInput,
  type LibraryAssetDetail,
  type LibraryAssetEntry,
  type LibraryAssetRecord,
  type LibraryBatchResult,
  type LibraryPage,
  type LibraryQuery,
  type LibraryThumbnail,
  type LibraryVersionInfo,
  type LibraryVersionRef,
  type EntranceMark,
  type ExtractionReceipt,
  type ExtractionUndo,
} from './types';

const DB_NAME = 'owf-asset-library';
const DB_VERSION = 2;
const OPERATIONS = 'extractionOperations';
const UNDONE = 'withdrawnExtractions';
const BY_BATCH = 'byBatch';
const STORE_ASSETS = 'assets';
const STORE_VERSIONS = 'versions';
const STORE_BLOBS = 'blobs';
const STORE_THUMBNAILS = 'thumbnails';

function versionKey(ref: LibraryVersionRef): string {
  return `${ref.assetId}@${ref.version}`;
}

// Compare the head inside the write transaction, after asynchronous parsing and hashing.
function checkHead(
  current: LibraryAssetEntry | undefined,
  expected: number,
  next?: LibraryAssetEntry,
) {
  if (
    (current?.latestVersion ?? 0) !== expected ||
    (current && next && (current.revision ?? 0) + 1 !== next.revision)
  )
    throw new Error('素材已变化或已移除，请刷新后重试');
}

function generateAssetId(): string {
  const random =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14).padEnd(12, '0');
  return `asset-${random}`;
}

async function computeDigest(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const hash = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
    return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Deterministic fallback when WebCrypto subtle is unavailable.
  let h = 2166136261;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i]!;
    h = Math.imul(h, 16777619);
  }
  return `fnv32-${(h >>> 0).toString(16).padStart(8, '0')}`;
}

function displayNameFromFile(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  const stripped = base.replace(/\.(schem|litematic|nbt|mcstructure)$/i, '');
  return stripped || base;
}

function isFileLike(input: File | LibraryAddInput): input is File {
  return typeof (input as File).arrayBuffer === 'function';
}

function extractBlueprintSize(bytes: Uint8Array): XYZ | undefined {
  if (bytes.length < 8) return undefined;
  const magic = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!);
  if (magic !== 'OWS1') return undefined;
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const headerLen = view.getUint32(4, true);
    if (8 + headerLen > bytes.length) return undefined;
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + headerLen))) as {
      size?: unknown;
    };
    if (
      Array.isArray(json.size) &&
      json.size.length === 3 &&
      json.size.every((n) => typeof n === 'number' && Number.isInteger(n) && n > 0)
    ) {
      return [json.size[0], json.size[1], json.size[2]] as XYZ;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

// The extraction encoder returns a native Bedrock structure. Derive the
// dimensions from the exact stored copy, including holes.
// Only run on a generated extraction, never arbitrary library file imports.
async function extractedBedrockSize(bytes: Uint8Array): Promise<XYZ> {
  const { data } = await readNbt(bytes, {
    endian: 'little',
    compression: null,
    bedrockLevel: false,
    rootName: true,
  });
  const root = data as CompoundTag;
  const layers = (root.structure as CompoundTag | undefined)?.block_indices;
  const size = Array.isArray(root.size) ? root.size.map(Number) : [];
  const [x, y, z] = size as XYZ;
  if (
    Number(root.format_version) !== 1 ||
    size.length !== 3 ||
    !size.every((n) => Number.isInteger(n) && n > 0) ||
    x > 64 ||
    y > 384 ||
    z > 64 ||
    x * y * z > 1_000_000 ||
    !Array.isArray(layers) ||
    layers.length !== 2 ||
    layers.some((layer) => !Array.isArray(layer) || layer.length !== x * y * z)
  ) {
    throw new Error('提取的基岩结构尺寸与实际存储层不符，未加入素材库');
  }
  return [x, y, z];
}

function cloneBytes(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.byteLength);
  out.set(bytes);
  return out;
}

/** Storage backend isolating index metadata, version rows, raw source blobs, and thumbnails. */
export interface LibraryBackend {
  storeExtracted(
    batchId: string,
    opId: string,
    input: Prepared,
    signal?: AbortSignal,
  ): Promise<LibraryVersionRef>;
  undoExtraction(batchId: string, signal?: AbortSignal): Promise<ExtractionUndo>;
  extractionReceipts(batchId: string): Promise<ExtractionReceipt[]>;
  extractionUndone(batchId: string): Promise<boolean>;
  restoreExtracted(opId: string): Promise<LibraryVersionRef>;
  listEntries(): Promise<LibraryAssetEntry[]>;
  getEntry(assetId: string): Promise<LibraryAssetEntry | undefined>;
  getVersion(ref: LibraryVersionRef): Promise<LibraryVersionInfo | undefined>;
  getBlob(ref: LibraryVersionRef): Promise<Uint8Array | undefined>;
  getThumbnail(ref: LibraryVersionRef): Promise<LibraryThumbnail | undefined>;
  putAssetAndVersion(
    entry: LibraryAssetEntry,
    version: LibraryVersionInfo,
    blob: Uint8Array,
  ): Promise<void>;
  putEntry(entry: LibraryAssetEntry, review?: FacadeUpdate): Promise<void>;
  putThumbnail(thumb: LibraryThumbnail): Promise<void>;
  deleteAsset(assetId: string, versions: readonly number[]): Promise<void>;
  clearThumbnails(): Promise<void>;
}

interface FacadeUpdate {
  entrance?: EntranceMark;
  version: number;
  digest: string;
  labels: string;
}

function reviewedVersion(current: LibraryVersionInfo | undefined, review: FacadeUpdate) {
  if (!current || current.digest !== review.digest) throw new Error('复核的素材版本已失效');
  return { ...current, facade: review.labels, entrance: structuredClone(review.entrance) };
}

/** In-memory backend for unit tests and environments without IndexedDB. */
export class MemoryLibraryBackend implements LibraryBackend {
  private readonly operations = new Map<string, Operation>();
  private readonly undone = new Set<string>();
  private readonly entries = new Map<string, LibraryAssetEntry>();
  private readonly versions = new Map<string, LibraryVersionInfo>();
  private readonly blobs = new Map<string, Uint8Array>();
  private readonly thumbnails = new Map<string, LibraryThumbnail>();

  async listEntries(): Promise<LibraryAssetEntry[]> {
    return [...this.entries.values()].map((e) => ({
      ...e,
      tags: [...e.tags],
      versions: [...e.versions],
      ...(e.size ? { size: [...e.size] as XYZ } : {}),
    }));
  }

  async getEntry(assetId: string): Promise<LibraryAssetEntry | undefined> {
    const e = this.entries.get(assetId);
    if (!e) return undefined;
    return {
      ...e,
      tags: [...e.tags],
      versions: [...e.versions],
      ...(e.size ? { size: [...e.size] as XYZ } : {}),
    };
  }

  async getVersion(ref: LibraryVersionRef): Promise<LibraryVersionInfo | undefined> {
    const v = this.versions.get(versionKey(ref));
    return v ? structuredClone(v) : undefined;
  }

  async getBlob(ref: LibraryVersionRef): Promise<Uint8Array | undefined> {
    const b = this.blobs.get(versionKey(ref));
    return b ? cloneBytes(b) : undefined;
  }

  async getThumbnail(ref: LibraryVersionRef): Promise<LibraryThumbnail | undefined> {
    const t = this.thumbnails.get(versionKey(ref));
    return t ? { ...t, data: cloneBytes(t.data) } : undefined;
  }

  async putAssetAndVersion(
    entry: LibraryAssetEntry,
    version: LibraryVersionInfo,
    blob: Uint8Array,
  ): Promise<void> {
    const key = versionKey(version);
    checkHead(this.entries.get(entry.assetId), version.version - 1, entry);
    if (this.versions.has(key)) throw new Error('素材版本已存在');
    this.blobs.set(key, cloneBytes(blob));
    this.versions.set(key, structuredClone(version));
    this.entries.set(entry.assetId, {
      ...entry,
      tags: [...entry.tags],
      versions: [...entry.versions],
      ...(entry.size ? { size: [...entry.size] as XYZ } : {}),
    });
  }

  async putEntry(entry: LibraryAssetEntry, review?: FacadeUpdate): Promise<void> {
    checkHead(this.entries.get(entry.assetId), entry.latestVersion, entry);
    if (review) {
      const key = versionKey({ assetId: entry.assetId, version: review.version });
      this.versions.set(key, reviewedVersion(this.versions.get(key), review));
    }
    this.entries.set(entry.assetId, {
      ...entry,
      tags: [...entry.tags],
      versions: [...entry.versions],
      ...(entry.size ? { size: [...entry.size] as XYZ } : {}),
    });
  }

  async putThumbnail(thumb: LibraryThumbnail): Promise<void> {
    this.thumbnails.set(versionKey(thumb), { ...thumb, data: cloneBytes(thumb.data) });
  }

  async deleteAsset(assetId: string, versions: readonly number[]): Promise<void> {
    checkHead(this.entries.get(assetId), versions.at(-1) ?? 0);
    this.entries.delete(assetId);
    for (const v of versions) {
      const key = versionKey({ assetId, version: v });
      this.versions.delete(key);
      this.blobs.delete(key);
      this.thumbnails.delete(key);
    }
  }

  async clearThumbnails(): Promise<void> {
    this.thumbnails.clear();
  }

  // No await inside these mutations. Validation and copying precede publication.
  async storeExtracted(batch: string, id: string, input: Prepared, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.undone.has(batch)) throw new Error('提取批次已撤回');
    const old = this.operations.get(id);
    const op = attach(
      batch,
      id,
      input,
      old,
      old && this.entries.get(old.assetId),
      old && this.blobs.get(versionKey(old)),
    );
    if (!old) {
      const key = versionKey(op);
      if (this.entries.has(op.assetId) || this.versions.has(key)) throw new Error('素材标识已存在');
      const copy = structuredClone(input);
      this.entries.set(op.assetId, copy.entry);
      this.versions.set(key, copy.version);
      this.blobs.set(key, copy.raw);
    }
    this.operations.set(id, op);
    return reference(op);
  }

  async extractionReceipts(batch: string) {
    return [...this.operations.values()]
      .filter((op) => op.batches.includes(batch))
      .map(receipt)
      .sort((a, b) => (a.opId < b.opId ? -1 : a.opId > b.opId ? 1 : 0));
  }

  async extractionUndone(batch: string) {
    return this.undone.has(batch);
  }

  async undoExtraction(batch: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const changes = [...this.operations.values()]
      .filter((op) => op.batches.includes(batch))
      .map((op) => release(op, batch, this.entries.get(op.assetId)));
    let removed = 0;
    for (const op of changes) {
      this.operations.set(op.opId, op);
      if (op.archived) {
        this.entries.delete(op.assetId);
        removed++;
      }
    }
    this.undone.add(batch);
    return { removed, preserved: changes.length - removed };
  }

  async restoreExtracted(id: string) {
    const op = this.operations.get(id);
    const entry = restore(op);
    if (
      !op ||
      this.entries.has(entry.assetId) ||
      !this.blobs.has(versionKey(op)) ||
      !this.versions.has(versionKey(op))
    )
      throw new Error('归档素材缺失或标识冲突');
    this.entries.set(entry.assetId, entry);
    delete op.archived;
    return reference(op);
  }
}

function wrapIdbError(error: unknown, fallback: string): Error {
  const err = error as { name?: string; message?: string } | undefined;
  if (err?.name === 'QuotaExceededError') {
    return new Error('本地素材库存储空间不足，已保留原有记录');
  }
  return new Error(err?.message ? `${fallback}：${err.message}` : fallback);
}

/**
 * IndexedDB backend separating index (`assets`), version metadata (`versions`),
 * original raw file bytes (`blobs`), and discardable thumbnails (`thumbnails`).
 * Never stores large binaries or base64 strings in `localStorage`.
 */
export class IndexedDbLibraryBackend implements LibraryBackend {
  private dbPromise?: Promise<IDBDatabase>;

  constructor(private readonly dbName = DB_NAME) {}

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    if (typeof globalThis.indexedDB === 'undefined') {
      return Promise.reject(new Error('当前环境不支持 IndexedDB 本地素材库'));
    }
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = globalThis.indexedDB.open(this.dbName, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(OPERATIONS)) {
          db.createObjectStore(OPERATIONS, { keyPath: 'opId' }).createIndex(BY_BATCH, 'batches', {
            multiEntry: true,
          });
        }
        if (!db.objectStoreNames.contains(UNDONE)) db.createObjectStore(UNDONE);
        if (!db.objectStoreNames.contains(STORE_ASSETS)) {
          db.createObjectStore(STORE_ASSETS, { keyPath: 'assetId' });
        }
        if (!db.objectStoreNames.contains(STORE_VERSIONS)) {
          db.createObjectStore(STORE_VERSIONS);
        }
        if (!db.objectStoreNames.contains(STORE_BLOBS)) {
          db.createObjectStore(STORE_BLOBS);
        }
        if (!db.objectStoreNames.contains(STORE_THUMBNAILS)) {
          db.createObjectStore(STORE_THUMBNAILS);
        }
      };
      req.onsuccess = () => {
        req.result.onversionchange = () => {
          req.result.close();
          this.dbPromise = undefined;
        };
        resolve(req.result);
      };
      req.onerror = () => reject(wrapIdbError(req.error, '打开本地素材库失败'));
    });
    return this.dbPromise;
  }

  private async runTx<T>(
    stores: string[],
    mode: IDBTransactionMode,
    work: (tx: IDBTransaction) => Promise<T> | T,
    signal?: AbortSignal,
  ): Promise<T> {
    const db = await this.open();
    // Opening can wait for a schema upgrade. Once started, the transaction
    // publishes both the change and its receipt, or rolls both back.
    signal?.throwIfAborted();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let value: T;
      let hasValue = false;
      tx.oncomplete = () => {
        if (hasValue) resolve(value);
        else resolve(undefined as T);
      };
      tx.onabort = () => reject(wrapIdbError(tx.error, '素材库事务已回滚，原有数据保持不变'));
      tx.onerror = () => reject(wrapIdbError(tx.error, '素材库读写失败'));
      Promise.resolve()
        .then(() => work(tx))
        .then((res) => {
          value = res;
          hasValue = true;
        })
        .catch((err) => {
          try {
            tx.abort();
          } catch {
            // Already aborted.
          }
          reject(wrapIdbError(err, '素材库操作失败'));
        });
    });
  }

  private reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async listEntries(): Promise<LibraryAssetEntry[]> {
    return this.runTx([STORE_ASSETS], 'readonly', (tx) =>
      this.reqToPromise(tx.objectStore(STORE_ASSETS).getAll() as IDBRequest<LibraryAssetEntry[]>),
    );
  }

  async getEntry(assetId: string): Promise<LibraryAssetEntry | undefined> {
    return this.runTx([STORE_ASSETS], 'readonly', (tx) =>
      this.reqToPromise(
        tx.objectStore(STORE_ASSETS).get(assetId) as IDBRequest<LibraryAssetEntry | undefined>,
      ),
    );
  }

  async getVersion(ref: LibraryVersionRef): Promise<LibraryVersionInfo | undefined> {
    return this.runTx([STORE_VERSIONS], 'readonly', (tx) =>
      this.reqToPromise(
        tx.objectStore(STORE_VERSIONS).get(versionKey(ref)) as IDBRequest<
          LibraryVersionInfo | undefined
        >,
      ),
    );
  }

  async getBlob(ref: LibraryVersionRef): Promise<Uint8Array | undefined> {
    return this.runTx([STORE_BLOBS], 'readonly', async (tx) => {
      const raw = await this.reqToPromise(
        tx.objectStore(STORE_BLOBS).get(versionKey(ref)) as IDBRequest<
          Uint8Array | ArrayBuffer | undefined
        >,
      );
      if (!raw) return undefined;
      return raw instanceof Uint8Array ? cloneBytes(raw) : new Uint8Array(raw);
    });
  }

  async getThumbnail(ref: LibraryVersionRef): Promise<LibraryThumbnail | undefined> {
    return this.runTx([STORE_THUMBNAILS], 'readonly', async (tx) => {
      const raw = await this.reqToPromise(
        tx.objectStore(STORE_THUMBNAILS).get(versionKey(ref)) as IDBRequest<
          LibraryThumbnail | undefined
        >,
      );
      if (!raw) return undefined;
      return { ...raw, data: cloneBytes(raw.data) };
    });
  }

  async putAssetAndVersion(
    entry: LibraryAssetEntry,
    version: LibraryVersionInfo,
    blob: Uint8Array,
  ): Promise<void> {
    const key = versionKey(version);
    await this.runTx([STORE_ASSETS, STORE_VERSIONS, STORE_BLOBS], 'readwrite', async (tx) => {
      checkHead(
        await this.reqToPromise(tx.objectStore(STORE_ASSETS).get(entry.assetId)),
        version.version - 1,
        entry,
      );
      tx.objectStore(STORE_BLOBS).add(cloneBytes(blob), key);
      tx.objectStore(STORE_VERSIONS).add(version, key);
      tx.objectStore(STORE_ASSETS).put(entry);
    });
  }

  async putEntry(entry: LibraryAssetEntry, review?: FacadeUpdate): Promise<void> {
    await this.runTx(
      review ? [STORE_ASSETS, STORE_VERSIONS] : [STORE_ASSETS],
      'readwrite',
      async (tx) => {
        checkHead(
          await this.reqToPromise(tx.objectStore(STORE_ASSETS).get(entry.assetId)),
          entry.latestVersion,
          entry,
        );
        if (review) {
          const versions = tx.objectStore(STORE_VERSIONS);
          const key = versionKey({ assetId: entry.assetId, version: review.version });
          const current = await this.reqToPromise<LibraryVersionInfo | undefined>(
            versions.get(key),
          );
          versions.put(reviewedVersion(current, review), key);
        }
        tx.objectStore(STORE_ASSETS).put(entry);
      },
    );
  }

  async putThumbnail(thumb: LibraryThumbnail): Promise<void> {
    await this.runTx([STORE_THUMBNAILS], 'readwrite', (tx) => {
      tx.objectStore(STORE_THUMBNAILS).put(
        { ...thumb, data: cloneBytes(thumb.data) },
        versionKey(thumb),
      );
    });
  }

  async deleteAsset(assetId: string, versions: readonly number[]): Promise<void> {
    await this.runTx(
      [STORE_ASSETS, STORE_VERSIONS, STORE_BLOBS, STORE_THUMBNAILS],
      'readwrite',
      async (tx) => {
        checkHead(
          await this.reqToPromise(tx.objectStore(STORE_ASSETS).get(assetId)),
          versions.at(-1) ?? 0,
        );
        tx.objectStore(STORE_ASSETS).delete(assetId);
        for (const v of versions) {
          const key = versionKey({ assetId, version: v });
          tx.objectStore(STORE_VERSIONS).delete(key);
          tx.objectStore(STORE_BLOBS).delete(key);
          tx.objectStore(STORE_THUMBNAILS).delete(key);
        }
      },
    );
  }

  async clearThumbnails(): Promise<void> {
    await this.runTx([STORE_THUMBNAILS], 'readwrite', (tx) => {
      tx.objectStore(STORE_THUMBNAILS).clear();
    });
  }

  async storeExtracted(batch: string, id: string, input: Prepared, signal?: AbortSignal) {
    return this.runTx(
      [STORE_ASSETS, STORE_VERSIONS, STORE_BLOBS, OPERATIONS, UNDONE],
      'readwrite',
      async (tx) => {
        const ops = tx.objectStore(OPERATIONS);
        const entries = tx.objectStore(STORE_ASSETS);
        const blobs = tx.objectStore(STORE_BLOBS);
        const versions = tx.objectStore(STORE_VERSIONS);
        if (await this.reqToPromise(tx.objectStore(UNDONE).count(batch)))
          throw new Error('提取批次已撤回');
        const old: Operation | undefined = await this.reqToPromise(ops.get(id));
        const key = versionKey(old ?? input.version);
        const exists = old && (await this.reqToPromise(versions.count(key)));
        const op = attach(
          batch,
          id,
          input,
          old,
          exists ? await this.reqToPromise(entries.get(old!.assetId)) : undefined,
          exists ? await this.reqToPromise(blobs.get(key)) : undefined,
        );
        if (!old) {
          entries.add(input.entry);
          versions.add(input.version, key);
          blobs.add(input.raw, key);
        }
        if (op !== old) ops.put(op);
        return reference(op);
      },
      signal,
    );
  }

  private operationsFor(tx: IDBTransaction, batch: string): Promise<Operation[]> {
    return this.reqToPromise(tx.objectStore(OPERATIONS).index(BY_BATCH).getAll(batch));
  }

  async extractionReceipts(batch: string) {
    return this.runTx([OPERATIONS], 'readonly', async (tx) =>
      (await this.operationsFor(tx, batch)).map(receipt),
    );
  }

  async extractionUndone(batch: string) {
    return this.runTx(
      [UNDONE],
      'readonly',
      async (tx) => (await this.reqToPromise(tx.objectStore(UNDONE).count(batch))) > 0,
    );
  }

  async undoExtraction(batch: string, signal?: AbortSignal) {
    return this.runTx(
      [OPERATIONS, UNDONE, STORE_ASSETS],
      'readwrite',
      async (tx) => {
        const entries = tx.objectStore(STORE_ASSETS);
        const changes = await this.operationsFor(tx, batch);
        let removed = 0;
        for (const old of changes) {
          const op = release(old, batch, await this.reqToPromise(entries.get(old.assetId)));
          tx.objectStore(OPERATIONS).put(op);
          if (op.archived) {
            entries.delete(op.assetId);
            removed++;
          }
        }
        // Includes cancellation before the first asset finished parsing.
        tx.objectStore(UNDONE).put(true, batch);
        return { removed, preserved: changes.length - removed };
      },
      signal,
    );
  }

  async restoreExtracted(id: string) {
    return this.runTx(
      [OPERATIONS, STORE_ASSETS, STORE_VERSIONS, STORE_BLOBS],
      'readwrite',
      async (tx) => {
        const ops = tx.objectStore(OPERATIONS);
        const op: Operation | undefined = await this.reqToPromise(ops.get(id));
        const entry = restore(op);
        if (
          !op ||
          !(await this.reqToPromise(tx.objectStore(STORE_BLOBS).count(versionKey(op)))) ||
          !(await this.reqToPromise(tx.objectStore(STORE_VERSIONS).count(versionKey(op))))
        )
          throw new Error('归档素材缺失');
        tx.objectStore(STORE_ASSETS).add(entry);
        delete op.archived;
        ops.put(op);
        return reference(op);
      },
    );
  }
}

export function createDefaultLibraryBackend(): LibraryBackend {
  return typeof globalThis.indexedDB !== 'undefined'
    ? new IndexedDbLibraryBackend()
    : new MemoryLibraryBackend();
}

function buildRecord(entry: LibraryAssetEntry, version: LibraryVersionInfo): LibraryAssetRecord {
  return validateContractRecord({
    schema: 1,
    assetId: entry.assetId,
    version: version.version,
    name: entry.name,
    format: version.format,
    platform: version.platform,
    bytes: version.bytes,
    favorite: entry.favorite,
    tags: entry.tags,
    updatedAt: entry.updatedAt,
  });
}

/**
 * Persistent cross-project local asset library.
 * Reuses `assetInput` from `../assets.ts` to validate and parse all 4 structure formats
 * without duplicating decoders or persisting transient `OWS1` buffers.
 */
export class AssetLibraryStore {
  constructor(
    private readonly backend: LibraryBackend = createDefaultLibraryBackend(),
    private readonly now: () => number = () => Date.now(),
  ) {}

  private async normalizeInput(input: File | LibraryAddInput): Promise<{
    fileName: string;
    raw: Uint8Array;
    format: LibraryVersionInfo['format'];
    platform: LibraryVersionInfo['platform'];
    displayName: string;
    tags: string[];
    favorite: boolean;
    size?: XYZ;
    part?: LibraryVersionInfo['part'];
  }> {
    if (/\.owfpart\.json$/i.test(input.name)) input = await readOwfPart(input);
    const fileName = input.name.split(/[\\/]/).pop() ?? input.name;
    const format = formatFromFileName(fileName);
    if (!format) {
      throw new Error('请选择 .schem、.litematic、.nbt 或 .mcstructure 素材文件');
    }
    const raw = isFileLike(input)
      ? new Uint8Array(await input.arrayBuffer())
      : cloneBytes(input.bytes);
    validateFileBytes(raw.byteLength);

    // Reuse the existing assetInput validator (never duplicate blueprint/NBT parsers).
    const fileObj = new File([cloneBytes(raw) as BlobPart], fileName);
    const parsed = await assetInput(fileObj);
    const size = extractBlueprintSize(parsed.bytes);

    const displayName = validateDisplayName(
      !isFileLike(input) && input.displayName ? input.displayName : displayNameFromFile(fileName),
    );
    const tags = !isFileLike(input) && input.tags ? validateTags(input.tags) : [];
    const favorite = !isFileLike(input) && input.favorite === true;

    return {
      fileName,
      raw,
      format: parsed.format,
      platform: platformForFormat(parsed.format),
      displayName,
      tags,
      favorite,
      size,
      ...(!isFileLike(input) && input.part ? { part: structuredClone(input.part) } : {}),
    };
  }

  /**
   * Adds a local structure file as a brand-new asset with an opaque `assetId`.
   * Same display name with different content never overwrites an existing entry.
   */
  async addAsset(input: File | LibraryAddInput): Promise<LibraryAssetDetail> {
    const { entry, version, raw } = await this.prepare(input);
    await this.backend.putAssetAndVersion(entry, version, raw);
    return { entry, version, record: buildRecord(entry, version) };
  }

  async storeExtracted(
    batchId: string,
    opId: string,
    input: LibraryAddInput,
    signal?: AbortSignal,
  ): Promise<LibraryVersionRef> {
    signal?.throwIfAborted();
    extractionKey(batchId);
    extractionKey(opId);
    const prepared = await this.prepare(input);
    signal?.throwIfAborted();
    if (prepared.version.format === 'mcstructure') {
      const size = await extractedBedrockSize(prepared.raw);
      signal?.throwIfAborted();
      prepared.version.size = size;
      prepared.entry.size = [...size];
    }
    prepared.entry.extractionOp = opId;
    return this.backend.storeExtracted(batchId, opId, prepared, signal);
  }

  async undoExtraction(batchId: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    return this.backend.undoExtraction(extractionKey(batchId), signal);
  }

  extractionReceipts(batchId: string) {
    return this.backend.extractionReceipts(extractionKey(batchId));
  }

  extractionUndone(batchId: string) {
    return this.backend.extractionUndone(extractionKey(batchId));
  }

  restoreExtracted(opId: string) {
    return this.backend.restoreExtracted(extractionKey(opId));
  }

  private async prepare(input: File | LibraryAddInput): Promise<Prepared> {
    const normalized = await this.normalizeInput(input);
    const digest = await computeDigest(normalized.raw);
    const ts = validateTimestamp(this.now());
    const assetId = validateAssetId(generateAssetId());
    const version: LibraryVersionInfo = {
      assetId,
      version: 1,
      fileName: normalized.fileName,
      format: normalized.format,
      platform: normalized.platform,
      bytes: normalized.raw.byteLength,
      digest,
      createdAt: ts,
      ...(normalized.part ? { part: normalized.part } : {}),
      ...(normalized.size ? { size: normalized.size } : {}),
    };
    const entry: LibraryAssetEntry = {
      assetId,
      name: normalized.displayName,
      latestVersion: 1,
      versions: [1],
      format: normalized.format,
      platform: normalized.platform,
      bytes: normalized.raw.byteLength,
      favorite: normalized.favorite,
      tags: normalized.tags,
      createdAt: ts,
      updatedAt: ts,
      ...(normalized.size ? { size: normalized.size } : {}),
    };
    return { entry, version, raw: normalized.raw };
  }

  /** Adds multiple files with per-item failure isolation. Never alters the active scene. */
  async addBatch(
    inputs: readonly (File | LibraryAddInput)[],
    progress?: (count: number) => void,
    signal?: AbortSignal,
  ): Promise<LibraryBatchResult> {
    return importLibraryBatch(inputs, (input) => this.addAsset(input), progress, signal);
  }

  /** Explicitly creates a new immutable version (`latest + 1`) on an existing asset. */
  async createVersion(assetId: string, input: File | LibraryAddInput): Promise<LibraryAssetDetail> {
    validateAssetId(assetId);
    const existing = await this.backend.getEntry(assetId);
    if (!existing) {
      throw new Error('目标素材不存在或已被移除');
    }
    const normalized = await this.normalizeInput(input);
    const digest = await computeDigest(normalized.raw);
    const nextVersion = existing.latestVersion + 1;
    const ts = validateTimestamp(this.now());
    const version: LibraryVersionInfo = {
      assetId,
      version: nextVersion,
      fileName: normalized.fileName,
      format: normalized.format,
      platform: normalized.platform,
      bytes: normalized.raw.byteLength,
      digest,
      createdAt: ts,
      ...(normalized.part ? { part: normalized.part } : {}),
      ...(normalized.size ? { size: normalized.size } : {}),
    };
    const nextEntry: LibraryAssetEntry = {
      ...existing,
      revision: (existing.revision ?? 0) + 1,
      latestVersion: nextVersion,
      versions: [...existing.versions, nextVersion],
      format: normalized.format,
      platform: normalized.platform,
      bytes: normalized.raw.byteLength,
      updatedAt: ts,
      ...(normalized.size ? { size: normalized.size } : {}),
    };
    await this.backend.putAssetAndVersion(nextEntry, version, normalized.raw);
    return { entry: nextEntry, version, record: buildRecord(nextEntry, version) };
  }

  /** Reads an exact version. Missing versions throw immediately (never fall back to latest). */
  async getVersion(ref: LibraryVersionRef): Promise<LibraryAssetDetail> {
    const clean = validateVersionRef(ref);
    const entry = await this.backend.getEntry(clean.assetId);
    if (!entry) {
      throw new Error(`素材 ${clean.assetId} 不存在或已被移除，请重新选择`);
    }
    const version = await this.backend.getVersion(clean);
    if (!version) {
      throw new Error(`素材 ${entry.name} 的版本 v${clean.version} 不存在，请重新选择`);
    }
    return { entry, version, record: buildRecord(entry, version) };
  }

  /** Persist only the review. Compare the head inside the same transaction as the version update. */
  async confirmFacade(
    ref: LibraryVersionRef,
    digest: string,
    revision: number,
    labels: string,
    entrance?: EntranceMark,
  ) {
    const { entry, version } = await this.getVersion(ref);
    if ((entry.revision ?? 0) !== revision || version.digest !== digest) {
      throw new Error('素材已变化，请重新打开立面复核');
    }
    if (
      version.format !== 'schem' ||
      !version.size ||
      labels.length !== version.size.reduce((a, b) => a * b, 1) ||
      !/^[0-5]+$/.test(labels)
    )
      throw new Error('立面标注与素材不匹配');
    const size = version.size;
    if (
      entrance &&
      (!['+X', '-X', '+Z', '-Z'].includes(entrance.face) ||
        entrance.local.length !== 3 ||
        entrance.local.some((n, i) => !Number.isInteger(n) || n < 0 || n >= size[i]!))
    ) {
      throw new Error('入口坐标或朝向无效');
    }
    await this.backend.putEntry(
      { ...entry, revision: revision + 1, updatedAt: validateTimestamp(this.now()) },
      { version: ref.version, digest, labels, entrance: structuredClone(entrance) },
    );
    return revision + 1;
  }

  /** Rebuilds a transient `AssetPayload` on demand via `assetInput` for session placement. */
  async toAssetPayload(ref: LibraryVersionRef): Promise<AssetPayload> {
    const { entry, version } = await this.getVersion(ref);
    const raw = await this.backend.getBlob(ref);
    if (!raw) {
      throw new Error(`素材版本 v${version.version} 的原始文件数据缺失`);
    }
    const file = new File([cloneBytes(raw) as BlobPart], version.fileName);
    const payload = await assetInput(file);
    // Protect the exact asset before handing it to a placement or upgrade.
    if (entry.extractionOp && !entry.revision) await this.markUsed(ref.assetId);
    return payload;
  }

  /** Reads raw un-wrapped original source bytes for an exact version. */
  async getOriginalBytes(ref: LibraryVersionRef): Promise<Uint8Array> {
    const { version } = await this.getVersion(ref);
    const raw = await this.backend.getBlob(ref);
    if (!raw) {
      throw new Error(`素材版本 v${version.version} 的原始文件数据缺失`);
    }
    return raw;
  }

  async toContractRecord(assetId: string, version?: number): Promise<LibraryAssetRecord> {
    validateAssetId(assetId);
    const entry = await this.backend.getEntry(assetId);
    if (!entry) {
      throw new Error(`素材 ${assetId} 不存在`);
    }
    const targetVersion = version ?? entry.latestVersion;
    const detail = await this.getVersion({ assetId, version: targetVersion });
    return detail.record;
  }

  async listAssets(query: LibraryQuery = {}): Promise<LibraryPage> {
    const entries = await this.backend.listEntries();
    const view = query.view ?? 'all';
    const search = query.search?.trim().toLocaleLowerCase() ?? '';
    const tag = query.tag?.trim() ?? '';
    const offset = Math.max(0, query.offset ?? 0);
    const limit = Math.min(200, Math.max(1, query.limit ?? 50));

    let filtered = entries.filter((e) => {
      if (view === 'favorites' && !e.favorite) return false;
      if (view === 'recent' && e.lastUsedAt === undefined) return false;
      if (query.format && e.format !== query.format) return false;
      if (query.platform && e.platform !== query.platform) return false;
      if (tag && !e.tags.includes(tag)) return false;
      if (search) {
        const hay = `${e.name} ${e.tags.join(' ')} ${e.format}`.toLocaleLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    filtered = filtered.sort((a, b) => {
      if (view === 'recent') {
        return (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0) || b.updatedAt - a.updatedAt;
      }
      return b.updatedAt - a.updatedAt || a.name.localeCompare(b.name, 'zh-CN');
    });

    return {
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
      offset,
      limit,
    };
  }

  async renameAsset(assetId: string, name: string): Promise<LibraryAssetEntry> {
    validateAssetId(assetId);
    const entry = await this.backend.getEntry(assetId);
    if (!entry) throw new Error('素材不存在');
    const next: LibraryAssetEntry = {
      ...entry,
      name: validateDisplayName(name),
      revision: (entry.revision ?? 0) + 1,
      updatedAt: validateTimestamp(this.now()),
    };
    await this.backend.putEntry(next);
    return next;
  }

  async setTags(assetId: string, tags: readonly string[]): Promise<LibraryAssetEntry> {
    validateAssetId(assetId);
    const entry = await this.backend.getEntry(assetId);
    if (!entry) throw new Error('素材不存在');
    const next: LibraryAssetEntry = {
      ...entry,
      tags: validateTags(tags),
      revision: (entry.revision ?? 0) + 1,
      updatedAt: validateTimestamp(this.now()),
    };
    await this.backend.putEntry(next);
    return next;
  }

  async setFavorite(assetId: string, favorite: boolean): Promise<LibraryAssetEntry> {
    validateAssetId(assetId);
    const entry = await this.backend.getEntry(assetId);
    if (!entry) throw new Error('素材不存在');
    const next: LibraryAssetEntry = {
      ...entry,
      favorite,
      revision: (entry.revision ?? 0) + 1,
      updatedAt: validateTimestamp(this.now()),
    };
    await this.backend.putEntry(next);
    return next;
  }

  async markUsed(assetId: string): Promise<LibraryAssetEntry> {
    validateAssetId(assetId);
    const entry = await this.backend.getEntry(assetId);
    if (!entry) throw new Error('素材不存在');
    const ts = validateTimestamp(this.now());
    const next: LibraryAssetEntry = {
      ...entry,
      lastUsedAt: ts,
      revision: (entry.revision ?? 0) + 1,
    };
    await this.backend.putEntry(next);
    return next;
  }

  /** Removes only the library record and its cached versions/thumbnails. Never touches source files or saved projects. */
  async removeAsset(assetId: string): Promise<void> {
    validateAssetId(assetId);
    const entry = await this.backend.getEntry(assetId);
    if (!entry) return;
    await this.backend.deleteAsset(assetId, entry.versions);
  }

  async setThumbnail(ref: LibraryVersionRef, mimeType: string, data: Uint8Array): Promise<void> {
    const clean = validateVersionRef(ref);
    if (data.byteLength < 1 || data.byteLength > MAX_LIBRARY_THUMBNAIL_BYTES) {
      throw new Error('缩略图大小超出 512 KiB 限制');
    }
    await this.backend.putThumbnail({
      assetId: clean.assetId,
      version: clean.version,
      mimeType,
      data: cloneBytes(data),
      createdAt: validateTimestamp(this.now()),
    });
  }

  async getThumbnail(ref: LibraryVersionRef): Promise<LibraryThumbnail | undefined> {
    return this.backend.getThumbnail(validateVersionRef(ref));
  }

  async clearThumbnails(): Promise<void> {
    await this.backend.clearThumbnails();
  }
}
