import type { Stamp } from './surface-atlas';
import type { FineTile } from './world-profile';

export type FineAddress = { key: string; x: number; z: number };
type FineRow = FineAddress & Pick<FineTile, 'top' | 'rgb'>;
// A fixed-size direct-mapped scratch cache. Collisions evict only navigation
// pixels. Always compare the full verified region fingerprint and coordinate.
export function fineSlot({ x, z, key }: FineAddress) {
  let hash = Math.imul(x, 73856093) ^ Math.imul(z, 19349663);
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  return ['hd-1', hash & 8191];
}
export function restoredFine(address: FineAddress, row?: FineRow): FineTile | undefined {
  if (
    !row ||
    row.key !== address.key ||
    row.x !== address.x ||
    row.z !== address.z ||
    !(row.rgb instanceof Uint32Array) ||
    row.rgb.length !== 256 ||
    !(row.top instanceof Int32Array) ||
    row.top.length !== 256
  )
    return;
  return { x: row.x, z: row.z, top: row.top, rgb: row.rgb, size: 3072 };
}

// Each transaction checkpoints the successfully decoded columns of one window.
// Entries are entirely disposable and contain no source paths or raw blocks.
export interface SurfaceStore {
  read(key: string): Promise<Stamp[]>;
  save(key: string, stamps: Stamp[], fine?: FineTile[]): Promise<void>;
  readFine?(keys: FineAddress[]): Promise<FineTile[]>;
  close(): void;
}
const bucket = 'windows';
export async function openSurfaceStore(): Promise<SurfaceStore> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('owf-world-overview', 1);
    req.onupgradeneeded = () => req.result.createObjectStore(bucket);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(Error('地图缓存在其他窗口中使用'));
    req.onsuccess = () => resolve(req.result);
  });
  db.onversionchange = () => db.close();
  return {
    read: (key) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(bucket, 'readonly');
        const q = t.objectStore(bucket).getAll(IDBKeyRange.bound([key, 0], [key, 1023]), 1024);
        t.oncomplete = () => resolve(q.result);
        t.onabort = () => reject(t.error);
      }),
    readFine: (keys) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(bucket, 'readonly');
        const store = t.objectStore(bucket);
        const rows = keys.map((k) => store.get(fineSlot(k)));
        t.oncomplete = () =>
          resolve(rows.flatMap((r, i) => restoredFine(keys[i]!, r.result) ?? []));
        t.onabort = () => reject(t.error);
      }),
    save: (key, stamps, fine) =>
      new Promise<void>((resolve, reject) => {
        const t = db.transaction(bucket, 'readwrite');
        t.oncomplete = () => resolve();
        t.onabort = () => reject(t.error);
        const store = t.objectStore(bucket);
        for (const s of stamps) store.put(s, [key, s.index]);
        for (const { x, z, top, rgb } of fine ?? []) {
          const row: FineRow = { key, x, z, top, rgb };
          store.put(row, fineSlot(row));
        }
      }),
    close: () => db.close(),
  };
}
