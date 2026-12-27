import { sourceLimits } from '../../../../packages/client/src/world-browser/source-input';
import type { WorldSourceDescriptor } from '../../../../packages/client/src/world-browser/types';
import type { MapTile } from './overview';

export const isWorldFile = (f: File) => /\.(zip|mcworld)$/i.test(f.name);
const limit = sourceLimits.entries;
const missing = '目录授权已失效，请重新选择该目录。';
function relative(file: File, path: string) {
  if (path.length > 1024 || path.split('/').length > 64)
    throw Error('所选目录层次或文件名超过上限');
  // Preserve the original browser File and its lastModified. The scanner
  // validates every relative path again, with the same checks as file inputs.
  if (!file.webkitRelativePath)
    Object.defineProperty(file, 'webkitRelativePath', { value: path, configurable: true });
  return file;
}
export async function readWorldDrop(transfer: DataTransfer, signal?: AbortSignal): Promise<File[]> {
  // Chromium revokes access after dispatch. Capture ALL handles synchronously.
  const entries = Array.from(transfer.items ?? [])
    .filter((i) => i.kind === 'file')
    .map((item) => ({ entry: item.webkitGetAsEntry?.(), file: item.getAsFile() }));
  const files: File[] = [];
  let count = 0;
  const check = () => {
    signal?.throwIfAborted();
    if (++count > limit) throw Error('拖入的目录超过 65,536 项，请单独选择存档');
  };
  async function visit(entry: FileSystemEntry, path: string) {
    check();
    if (path.length > 1024 || path.split('/').length > 64) throw Error('所选目录层次过深');
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      );
      files.push(relative(file, path));
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        signal?.throwIfAborted();
        const chunk = await new Promise<FileSystemEntry[]>((resolve, reject) =>
          reader.readEntries(resolve, reject),
        );
        if (!chunk.length) break;
        for (const child of chunk) await visit(child, path + '/' + child.name);
      }
    } else throw Error('此条目不是文件或目录');
  }
  if (!entries.length) files.push(...Array.from(transfer.files));
  for (const { entry, file } of entries) {
    if (entry?.isDirectory) await visit(entry, entry.name);
    else if (file) {
      check();
      files.push(file);
    } else if (entry) await visit(entry, entry.name);
    else throw Error(missing);
  }
  signal?.throwIfAborted();
  if (!files.length || files.length > limit) throw Error('请拖入一个有效存档目录或文件');
  return files;
}

type Directory = FileSystemDirectoryHandle & {
  values(): AsyncIterable<FileSystemDirectoryHandle | FileSystemFileHandle>;
  requestPermission?: (descriptor: { mode: 'read' }) => Promise<PermissionState>;
};
export type FolderAccess = { name: string; read: (signal: AbortSignal) => Promise<File[]> };
export function chooseFolder(): Promise<FolderAccess> | undefined {
  const choose = (
    window as Window & { showDirectoryPicker?: (options: { mode: 'read' }) => Promise<Directory> }
  ).showDirectoryPicker;
  if (!choose) return;
  return choose.call(window, { mode: 'read' }).then((dir) => ({
    name: dir.name,
    read: async (signal: AbortSignal) => {
      if (dir.requestPermission && (await dir.requestPermission({ mode: 'read' })) !== 'granted')
        throw Error(missing);
      const result: File[] = [];
      let count = 0;
      async function visit(handle: Directory, path: string) {
        for await (const child of handle.values()) {
          signal.throwIfAborted();
          if (++count > limit) throw Error('目录超过 65,536 项，请选择较小的存档目录');
          const next = path + '/' + child.name;
          if (next.length > 1024 || next.split('/').length > 64) throw Error('所选目录层次过深');
          if (child.kind === 'directory') await visit(child as Directory, next);
          else result.push(relative(await child.getFile(), next));
        }
      }
      await visit(dir, dir.name);
      signal.throwIfAborted();
      return result;
    },
  }));
}

export type RecentWorld = {
  id: string;
  name: string;
  platform: WorldSourceDescriptor['platform'];
  version: string;
  at: [number, number];
  thumb?: string;
  archive: boolean;
};
const storage = 'owf.recent-worlds.v1';
const activeFiles = new Map<string, readonly File[]>();
export const fileGrant = (id: string) => activeFiles.get(id);
const valid = (w: RecentWorld) =>
  !!w &&
  typeof w.id === 'string' &&
  w.id.length <= 256 &&
  !!w.id &&
  typeof w.name === 'string' &&
  w.name.length <= 128 &&
  ['java', 'mcworld', 'bedrock_dir'].includes(w.platform) &&
  typeof w.version === 'string' &&
  w.version.length <= 128 &&
  typeof w.archive === 'boolean' &&
  Array.isArray(w.at) &&
  w.at.length === 2 &&
  w.at.every((n) => Number.isInteger(n) && Math.abs(n) <= 30000000) &&
  (w.thumb === undefined ||
    (typeof w.thumb === 'string' &&
      w.thumb.length < 32000 &&
      /^data:image\/png;base64,[a-zA-Z0-9+/=]+$/.test(w.thumb)));
export function recentWorlds(): RecentWorld[] {
  try {
    const raw = localStorage.getItem(storage);
    if (!raw || raw.length > 512000) return [];
    const items = JSON.parse(raw);
    return Array.isArray(items) ? items.filter(valid).slice(0, 12) : [];
  } catch {
    return [];
  }
}
function save(rows: RecentWorld[]) {
  try {
    localStorage.setItem(storage, JSON.stringify(rows.slice(0, 12)));
  } catch {
    /* Optional UI history never blocks reading. */
  }
}
function thumbnail(tiles: MapTile[], at: [number, number]) {
  const canvas = document.createElement('canvas');
  canvas.width = 48;
  canvas.height = 48;
  // A one-shot 48×48 PNG should not wait for the 3D renderer's GPU queue.
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  const x0 = Math.floor(at[0] / 16) - 1,
    z0 = Math.floor(at[1] / 16) - 1;
  let painted = false;
  for (const tile of tiles) {
    if (
      tile.status !== 'loaded' ||
      Math.abs(tile.chunkX - x0 - 1) > 1 ||
      Math.abs(tile.chunkZ - z0 - 1) > 1
    )
      continue;
    tile.colors?.forEach((c, i) => {
      if (!c) return;
      ctx.fillStyle = c;
      ctx.fillRect(
        16 * (tile.chunkX - x0) + (i % 16),
        16 * (tile.chunkZ - z0) + Math.floor(i / 16),
        1,
        1,
      );
      painted = true;
    });
  }
  if (painted) return canvas.toDataURL('image/png');
}
export function rememberWorld(
  desc: WorldSourceDescriptor,
  files: readonly File[],
  at: [number, number],
  tiles: MapTile[],
) {
  const id = desc.sourceId,
    items = recentWorlds();
  let thumb = items.find((i) => i.id === id)?.thumb;
  try {
    thumb = thumbnail(tiles, at) ?? thumb;
  } catch {
    /* A failed thumbnail must not close an open project. */
  }
  const row: RecentWorld = {
    id,
    name: desc.displayName,
    platform: desc.platform,
    version: desc.version,
    at,
    archive: files.length === 1 && isWorldFile(files[0]!),
    thumb,
  };
  if (valid(row)) save([row, ...items.filter((i) => i.id !== id)]);
  activeFiles.delete(id);
  activeFiles.set(id, files);
  while (activeFiles.size > 4) activeFiles.delete(activeFiles.keys().next().value!);
}
export function forgetWorld(id: string) {
  activeFiles.delete(id);
  save(recentWorlds().filter((i) => i.id !== id));
}
export function releaseFiles(files: readonly File[]) {
  for (const [id, old] of activeFiles)
    if (old === files || (old.length === files.length && old[0] === files[0]))
      activeFiles.delete(id);
}
