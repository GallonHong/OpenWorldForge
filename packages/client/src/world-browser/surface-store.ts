import type { Stamp } from './surface-atlas';

// Each transaction checkpoints the successfully decoded columns of one window.
// Entries are entirely disposable and contain no source paths or raw blocks.
export interface SurfaceStore {
  read(key: string): Promise<Stamp[]>;
  save(key: string, stamps: Stamp[]): Promise<void>;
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
    save: (key, stamps) =>
      new Promise<void>((resolve, reject) => {
        const t = db.transaction(bucket, 'readwrite');
        t.oncomplete = () => resolve();
        t.onabort = () => reject(t.error);
        const store = t.objectStore(bucket);
        for (const s of stamps) store.put(s, [key, s.index]);
      }),
    close: () => db.close(),
  };
}
