import { invoke } from '@tauri-apps/api/core';
import type { EditStatus } from '../voxels';
import { frame } from '../world-browser/desktop';
import { digest, openWorldSource } from '../world-browser/source';
import { indexSource, MiB, sliceFile, type Input } from '../world-browser/source-input';
import { selectedArchiveRoot } from '../world-browser/world-discovery';

export type WorldCopy = {
  path: string;
  files: number;
  changed: number;
  regions: number;
  bedrock: boolean;
};
const packet = 4 * MiB;

async function* parts(input: Input, signal: AbortSignal) {
  if (!input.file && input.size > 128 * MiB)
    throw Error('单个压缩成员超过 128 MiB，请先在外部解包后选择完整目录');
  const bytes = input.file ? undefined : await input.read(signal);
  for (let offset = 0; offset < input.size || offset === 0; offset += packet) {
    signal.throwIfAborted();
    const end = Math.min(input.size, offset + packet);
    const data = bytes
      ? bytes.subarray(offset, end)
      : await sliceFile(input.file!, offset, end, signal);
    if (data.length !== end - offset) throw Error('世界成员读取不完整');
    yield { offset, data };
  }
}

/** Only a verified snapshot is streamed. The renderer never supplies a destination
 * or a replacement block list. Rust reads both old and new states from Editor. */
export async function exportWorldCopy(
  files: readonly File[],
  edit: EditStatus,
  signal: AbortSignal,
  onProgress: (message: string) => void = () => {},
): Promise<WorldCopy> {
  const source = edit.worldProject?.source;
  if (!source || edit.pending) throw Error('请打开世界工程并先应用或取消预览');
  signal.throwIfAborted();
  // Identity check only. Discard staged members after hashing, before starting
  // the independent, bounded stream into the app-owned copy.
  const { descriptor } = await openWorldSource(files, signal, onProgress, async () => {});
  if (
    descriptor.sourceId !== source.sourceId ||
    (descriptor.platform !== 'java') !== source.bedrock
  )
    throw Error('所选世界与编辑工程的来源不一致，请重新关联原始副本');
  const index = await indexSource(files, signal, onProgress);
  let job: number | undefined;
  const cancel = () => {
    if (job !== undefined) void invoke('cancel_world_export', { job }).catch(() => {});
  };
  try {
    const selected = selectedArchiveRoot(files, index.files);
    const levels = [...selected.keys()].filter((n) => /(^|\/)level\.dat$/.test(n));
    if (levels.length !== 1) throw Error('所选世界根目录发生变化，请重新打开');
    const root = levels[0]!.slice(0, -9);
    const members = [...selected]
      .filter(([name]) => name.startsWith(root))
      .map(([name, file]) => [name.slice(root.length), file] as const);
    const bytes = members.reduce((n, [, file]) => n + file.size, 0);
    if (!Number.isSafeInteger(bytes) || bytes > 64 * 1024 * MiB)
      throw Error('独立世界副本超过 64 GiB');
    onProgress('预检新世界所需空间与工程修订');
    signal.throwIfAborted();
    job = await invoke<number>('begin_world_export', {
      request: {
        token: edit.token,
        revision: edit.revision,
        sourceId: source.sourceId,
        files: members.length,
        bytes,
      },
    });
    signal.addEventListener('abort', cancel, { once: true });
    signal.throwIfAborted();
    const hashes: string[] = [];
    let seen = 0;
    for (const [path, file] of members) {
      onProgress('复制独立副本 ' + ++seen + ' / ' + members.length);
      for await (const { offset, data } of parts(file, signal)) {
        const checksum = await digest(data);
        signal.throwIfAborted();
        hashes.push(checksum);
        await invoke(
          'world_export_part',
          frame({ job, path, size: file.size, offset, checksum }, [data]),
        );
      }
    }
    let pos = 0;
    for (const [path, file] of members) {
      onProgress('复核来源 ' + (pos + 1) + ' / ' + hashes.length);
      for await (const { data } of parts(file, signal)) {
        if ((await digest(data)) !== hashes[pos++])
          throw Error('来源成员在复制期间发生变化：' + path);
      }
    }
    signal.throwIfAborted();
    if (hashes.length !== pos) throw Error('原始世界清单已发生变化');
    onProgress('核对修改区、未修改数据并回读新世界');
    signal.throwIfAborted();
    const result = await invoke<WorldCopy>('finish_world_export', { job });
    job = undefined;
    return result;
  } finally {
    signal.removeEventListener('abort', cancel);
    if (job !== undefined) await invoke('cancel_world_export', { job }).catch(() => {});
    await index.close();
  }
}
