import { invoke, isTauri } from '@tauri-apps/api/core';
import type { PackSource } from './types';

const MiB = 1024 * 1024;
const maxFile = 8 * MiB;
const maxEntries = 60000;
type ReadEntry = () => Promise<Uint8Array>;
export type ResourcePack = PackSource & { textureCount: number; version?: string };

function relevant(path: string) {
  return /(?:^|\/)(?:assets\/[^/]+\/(?:textures\/.*\.png(?:\.mcmeta)?|(?:blockstates|models)\/.+\.json)|textures\/(?:blocks\/.+\.png|terrain_texture\.json|flipbook_textures\.json)|blocks\.json|manifest\.json|pack\.mcmeta)$/i.test(
    path,
  );
}

function index(name: string, files: Map<string, ReadEntry>, version?: string): ResourcePack {
  const roots = new Map<string, 'java' | 'bedrock'>();
  for (const path of files.keys()) {
    const match = path.match(
      /^(.*?)(assets\/[^/]+\/textures\/block\/|textures\/blocks\/).+\.png$/i,
    );
    if (!match) continue;
    const root = match[1]!;
    const edition = match[2]!.startsWith('assets/') ? 'java' : 'bedrock';
    if (!roots.has(root) || edition === 'java') roots.set(root, edition);
  }
  const candidates = [...roots].filter(([root]) => !root.includes('assets/'));
  if (candidates.length !== 1)
    throw new Error(candidates.length ? '请选择单个资源包' : '未找到 Java 或基岩版方块 PNG 目录');
  const [prefix, edition] = candidates[0]!;
  const paths = new Set<string>();
  let textureCount = 0;
  for (const path of files.keys()) {
    if (!path.startsWith(prefix)) continue;
    const relative = path.slice(prefix.length);
    paths.add(relative);
    if (/(?:^|\/)textures\/blocks?\/.+\.png$/i.test(relative)) textureCount++;
  }
  return {
    key: crypto.randomUUID(),
    name,
    edition,
    paths,
    textureCount,
    version,
    async read(path) {
      if (paths.has(path)) return files.get(prefix + path)!();
      return undefined;
    },
  };
}

function add(files: Map<string, ReadEntry>, path: string, size: number, read: ReadEntry) {
  if (!relevant(path)) return;
  if (
    path.length > 512 ||
    path.startsWith('/') ||
    path.includes('\\') ||
    path.includes(':') ||
    path.includes('\0') ||
    path.split('/').some((s) => !s || s === '..' || s === '.')
  )
    throw new Error('资源包路径无效');
  if (files.has(path)) throw new Error('资源包包含重复路径');
  if (!Number.isSafeInteger(size) || size < 0 || size > maxFile)
    throw new Error('单个资源超过 8 MiB 或长度无效');
  files.set(path, read);
}

export function folderPack(list: File[]): ResourcePack {
  if (!list.length || list.length > maxEntries)
    throw new Error('请选择不超过 60000 个文件的资源包目录');
  const files = new Map<string, ReadEntry>();
  for (const file of list) {
    add(
      files,
      file.webkitRelativePath,
      file.size,
      async () => new Uint8Array(await file.arrayBuffer()),
    );
  }
  return index(list[0]!.webkitRelativePath.split('/')[0]!, files);
}

export async function archivePack(file: File, version?: string): Promise<ResourcePack> {
  if (!/\.(jar|zip|mcpack)$/i.test(file.name) || file.size > 128 * MiB)
    throw new Error('请选择 128 MiB 以内的 JAR、ZIP 或 MCPACK');
  const { BlobReader, ZipReader } = await import('@zip.js/zip.js/lib/zip-core-native.js');
  const reader = new ZipReader(new BlobReader(file), {
    useWebWorkers: false,
    useCompressionStream: true,
  });
  const files = new Map<string, ReadEntry>();
  let entries = 0;
  for await (const entry of reader.getEntriesGenerator()) {
    if (++entries > maxEntries) throw new Error('资源包文件数量超过上限');
    if (entry.directory || !relevant(entry.filename)) continue;
    if (entry.encrypted) throw new Error('无法读取加密的资源包');
    add(files, entry.filename, entry.uncompressedSize, async () => {
      const result = new Uint8Array(entry.uncompressedSize);
      let offset = 0;
      await entry.getData(
        new WritableStream<Uint8Array>({
          write(chunk) {
            if (offset + chunk.length > result.length) throw new Error('解压长度超出声明');
            result.set(chunk, offset);
            offset += chunk.length;
          },
        }),
        { checkSignature: true, useWebWorkers: false },
      );
      if (offset !== result.length) throw new Error('解压数据不完整');
      return result;
    });
  }
  return index(file.name, files, version);
}

export async function installedVersions(): Promise<string[]> {
  return isTauri() ? invoke('installed_versions') : [];
}
export async function vanillaPack(version: string) {
  const bytes = await invoke<ArrayBuffer>('read_vanilla', { version });
  return archivePack(new File([bytes], 'Minecraft ' + version + '.jar'), version);
}
