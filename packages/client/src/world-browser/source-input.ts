import type { FileEntry } from '@zip.js/zip.js';
export const MiB = 1024 * 1024;
export const sourceLimits = {
  entries: 65_536,
  archive: 128 * MiB,
  expanded: 256 * MiB,
  // A .zip world is opened by member. A large region set is never inflated at once.
  zip: 16 * 1024 * MiB,
  zipExpanded: 64 * 1024 * MiB,
  regionBytes: 128 * MiB,
  level: 4 * MiB,
  db: 64 * MiB,
  dbIpc: 16 * MiB,
  dbPart: 4 * MiB,
  stagedDb: 256 * MiB,
  dbFile: 32 * MiB,
  dbCount: 4096,
  headers: 64,
  records: 128,
  recordBytes: 16 * MiB,
} as const;
export type Progress = (message: string) => void;

export interface Input {
  size: number;
  stamp: number;
  file?: File;
  openRegion?(signal: AbortSignal): Promise<File>;
  read(signal: AbortSignal): Promise<Uint8Array>;
}
export class SourceChanged extends Error {
  constructor(name: string) {
    super(`来源文件 ${name} 已变化或不可读取，请关闭游戏并重新选择存档或导出副本`);
  }
}
export async function sliceFile(file: File, start: number, end: number, signal: AbortSignal) {
  signal.throwIfAborted();
  try {
    const bytes = new Uint8Array(await file.slice(start, end).arrayBuffer());
    signal.throwIfAborted();
    if (bytes.length !== end - start) throw new SourceChanged(file.name);
    return bytes;
  } catch {
    signal.throwIfAborted();
    throw new SourceChanged(file.name);
  }
}

function paths() {
  const files = new Map<string, Input>();
  let pathChars = 0;
  const names = new Map<string, { name: string; directory: boolean; explicit: boolean }>();
  function add(raw: string, input?: Input) {
    const path = raw.normalize('NFC');
    pathChars += path.length;
    if (pathChars > 8 * MiB) throw new Error('存档路径清单过大');
    const parts = path.split('/');
    if (
      path.length > 1024 ||
      parts.length > 64 ||
      parts.some(
        (part) =>
          !part ||
          /[\\:\x00-\x1f<>?"*|]|[ .]$/.test(part) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      )
    )
      throw new Error('存档含越界或无效路径');
    let name = '';
    for (const [i, part] of parts.entries()) {
      name += (i ? '/' : '') + part;
      const key = name.toLowerCase(),
        old = names.get(key),
        explicit = i === parts.length - 1,
        directory = !explicit || !input;
      if (old && (old.name !== name || old.directory !== directory || (old.explicit && explicit)))
        throw new Error(`存档路径冲突或重复：${part}`);
      if (names.size > 131072) throw new Error('存档目录层次超过索引预算');
      if (!old || explicit) names.set(key, { name, directory, explicit });
    }
    if (input) files.set(path, input);
  }
  return { files, add };
}

async function extract(entry: FileEntry, signal: AbortSignal) {
  signal.throwIfAborted();
  const bytes = new Uint8Array(entry.uncompressedSize);
  let offset = 0;
  try {
    await entry.getData(
      new WritableStream<Uint8Array>({
        write(part) {
          signal.throwIfAborted();
          if (offset + part.length > bytes.length) throw new Error('展开长度超出声明');
          bytes.set(part, offset);
          offset += part.length;
        },
      }),
      { signal, checkSignature: true, checkOverlappingEntry: true, useWebWorkers: false },
    );
    if (offset !== bytes.length) throw new Error('展开长度不符');
    signal.throwIfAborted();
    return bytes;
  } catch {
    signal.throwIfAborted();
    throw new Error(`归档条目损坏或压缩不受支持：${entry.filename}`);
  }
}

export async function indexSource(files: readonly File[], signal: AbortSignal, progress: Progress) {
  signal.throwIfAborted();
  if (!files.length || files.length > sourceLimits.entries)
    throw new Error('请选择一个世界目录、.zip 或 .mcworld，最多 65,536 个文件');
  const index = paths();
  const archive = files.length === 1 && /\.(mcworld|zip)$/i.test(files[0]!.name);
  if (!archive) {
    for (const [i, file] of files.entries()) {
      if (i > 0 && i % 1024 === 0) {
        progress(`已核对 ${i} / ${files.length} 个文件`);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      signal.throwIfAborted();
      const size = file.size,
        stamp = file.lastModified;
      index.add(file.webkitRelativePath || file.name, {
        size,
        stamp,
        file,
        read: (s) => sliceFile(file, 0, size, s),
      });
    }
    return { archive, files: index.files, close: async () => {} };
  }
  const file = files[0]!;
  const large = /\.zip$/i.test(file.name);
  if (file.size > (large ? sourceLimits.zip : sourceLimits.archive))
    throw new Error(large ? 'ZIP 存档超过 16 GiB' : '世界归档超过 128 MiB');
  const { ZipReader, BlobReader } = await import('@zip.js/zip.js/lib/zip-core-native.js');
  const zip = new ZipReader(new BlobReader(file), {
    useWebWorkers: false,
    useCompressionStream: true,
  });
  try {
    // Map survey and foreground editing use the same cache, but cancelling a
    // survey must never cancel a new foreground request.
    const regions = new Map<FileEntry, File>();
    let regionBytes = 0;
    const inflight = new Map<
      FileEntry,
      { controller: AbortController; readers: number; ready: Promise<File> }
    >();
    // Bound scratch space to a single unpacked member even when several
    // survey requests cross a region seam. Cache hits never join the queue.
    let unpackTail = Promise.resolve();
    async function region(entry: FileEntry, s: AbortSignal) {
      s.throwIfAborted();
      const cached = regions.get(entry);
      if (cached) {
        regions.delete(entry);
        regions.set(entry, cached);
        return cached;
      }
      let job = inflight.get(entry);
      if (!job || job.controller.signal.aborted) {
        const controller = new AbortController();
        const ready = unpackTail.then(() => unpackRegion(entry, controller.signal));
        unpackTail = ready.then(
          () => {},
          () => {},
        );
        job = { controller, readers: 0, ready };
        inflight.set(entry, job);
        const item = job;
        const retire = () => {
          if (inflight.get(entry) === item) inflight.delete(entry);
        };
        void ready.then(retire, retire);
      }
      const member = job;
      member.readers++;
      // A pan or a cancelled map survey releases only this waiter's lease.
      // Concurrent exact reads still receive the same validated ZIP member.
      return new Promise<File>((resolve, reject) => {
        let closed = false;
        const release = () => {
          if (closed) return;
          closed = true;
          s.removeEventListener('abort', cancel);
          member.readers--;
        };
        const cancel = () => {
          release();
          if (!member.readers) member.controller.abort();
          reject(s.reason ?? new DOMException('读取已取消', 'AbortError'));
        };
        s.addEventListener('abort', cancel, { once: true });
        member.ready.then(
          (file) => {
            release();
            resolve(file);
          },
          (reason) => {
            release();
            reject(reason);
          },
        );
      });
    }
    async function unpackRegion(entry: FileEntry, s: AbortSignal) {
      s.throwIfAborted();
      if (entry.uncompressedSize > sourceLimits.regionBytes)
        throw new Error('单个压缩区域展开超过 128 MiB，请改用世界目录');
      const bytes = await extract(entry, s);
      s.throwIfAborted();
      while (
        regions.size &&
        (regionBytes + bytes.length > sourceLimits.regionBytes || regions.size >= 8)
      ) {
        const first = regions.keys().next().value!;
        regionBytes -= regions.get(first)!.size;
        regions.delete(first);
      }
      const result = new File([bytes], entry.filename, { lastModified: entry.signature ?? 0 });
      regions.set(entry, result);
      regionBytes += result.size;
      return result;
    }
    let count = 0,
      expanded = 0;
    for await (const entry of zip.getEntriesGenerator()) {
      signal.throwIfAborted();
      if (++count > sourceLimits.entries) throw new Error('归档条目超过 65,536 个');
      const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (
        (mode !== 0 && mode !== (entry.directory ? 0x4000 : 0x8000)) ||
        (entry.externalFileAttributes & 0x400) !== 0
      )
        throw new Error('归档含链接或特殊文件');
      if (
        entry.encrypted ||
        entry.diskNumberStart !== 0 ||
        ![0, 8].includes(entry.compressionMethod)
      )
        throw new Error('不支持加密、分卷或未知压缩的世界归档');
      expanded += entry.uncompressedSize;
      if (
        !Number.isSafeInteger(expanded) ||
        expanded > (large ? sourceLimits.zipExpanded : sourceLimits.expanded) ||
        entry.uncompressedSize < 0
      )
        throw new Error(large ? 'ZIP 存档展开超过 64 GiB' : '归档展开超过 256 MiB');
      if (entry.directory) index.add(entry.filename.replace(/\/$/, ''));
      else
        index.add(entry.filename, {
          size: entry.uncompressedSize,
          stamp: entry.signature ?? 0,
          read: (s) => extract(entry, s),
          openRegion: (s) => region(entry, s),
        });
      if (count % 256 === 0) {
        progress(`核对归档清单，已检查 ${count} 项`);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    progress(`归档共 ${count} 项，声明展开 ${expanded} 字节，按需在内存中读取`);
    signal.throwIfAborted();
    return { archive, files: index.files, close: () => zip.close() };
  } catch (error) {
    await zip.close();
    signal.throwIfAborted();
    if (error instanceof Error && error.message === 'Unsafe filename')
      throw new Error('归档含越界路径');
    if (error instanceof Error && /^[a-z]/i.test(error.message))
      throw new Error('无法读取世界归档，文件可能已损坏或采用了不支持的格式');
    throw error;
  }
}
