/** Local job metadata only. The authoritative import receipt lives with the asset. */
const STORE = 'jobs';
let connection: Promise<IDBDatabase> | undefined;

function open() {
  if (connection) return connection;
  connection = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('owf-extraction-checkpoints', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => {
      connection = undefined;
      reject(request.error);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        connection = undefined;
      };
      resolve(db);
    };
  });
  return connection;
}

async function transact(
  key: string,
  mode: IDBTransactionMode,
  request: (s: IDBObjectStore) => IDBRequest,
) {
  if (!key.trim() || key.length > 512 || /[\x00-\x1f\x7f]/.test(key))
    throw new Error('提取断点标识无效');
  if (typeof indexedDB === 'undefined') throw new Error('当前环境无法保存提取断点');
  const db = await open();
  return new Promise<unknown>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    tx.onabort = () => reject(tx.error ?? new Error('提取断点操作已回滚'));
    const result = request(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(result.result);
  });
}

export async function loadCheckpoint(key: string): Promise<unknown | undefined> {
  return transact(key, 'readonly', (s) => s.get(key));
}

export async function saveCheckpoint(key: string, data: unknown): Promise<void> {
  // Snapshot before awaiting the database. No source File handles, binary blobs
  // or transient workspace credentials may survive a restart.
  const json = JSON.stringify(data, (field, value: unknown) => {
    if (
      /^(token|accessToken|refreshToken|credentials?|authorization|password|secret|apiKey|sourceWorld|rawBytes|worldBytes)$/i.test(
        field,
      ) ||
      (value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.getPrototypeOf(value) !== Object.prototype &&
        Object.getPrototypeOf(value) !== null)
    )
      throw new Error('提取断点仅保存任务元数据，不保存源存档或凭据');
    return value;
  });
  if (!json) throw new Error('提取断点为空');
  await transact(key, 'readwrite', (s) => s.put(JSON.parse(json), key));
}

export async function deleteCheckpoint(key: string): Promise<void> {
  await transact(key, 'readwrite', (s) => s.delete(key));
}
