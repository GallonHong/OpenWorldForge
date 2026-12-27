import { indexSource, sourceLimits, type Input, type Progress } from './source-input';
import { readLevel } from './source-level';

export type WorldChoice = {
  label: string;
  root: string;
  version: string;
  platform: 'java' | 'bedrock' | 'unknown';
  files: File[];
  issue?: string;
};
const maxRoots = 128;
const archives = new WeakMap<File, string>();
export const archiveSelection = (files: readonly File[]) =>
  files.length === 1 ? archives.get(files[0]!) : undefined;
const isZip = (f: File) => /\.(zip|mcworld)$/i.test(f.name);
const prefixOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);

// Keep the original validated archive entries and all lazy region readers.
// The selected prefix is bound to this exact in-memory File, never a string
// supplied to the native reader. No archive paths are persisted.
export function selectedArchiveRoot(files: readonly File[], indexed: Map<string, Input>) {
  const file = files.length === 1 ? files[0] : undefined;
  const prefix = file && archives.get(file);
  if (prefix === undefined) return indexed;
  if (!indexed.has(prefix + 'level.dat')) throw Error('所选归档中的世界已变化，请重新选择');
  const scoped = new Map<string, Input>();
  for (const [path, entry] of indexed)
    if (path.startsWith(prefix) && belongsTo(indexed, path) === prefix) scoped.set(path, entry);
  return scoped;
}
function belongsTo(indexed: Map<string, Input>, path: string) {
  let dir = prefixOf(path);
  while (!indexed.has(dir + 'level.dat')) {
    if (!dir) return undefined;
    dir = prefixOf(dir.slice(0, -1));
  }
  return dir;
}
function groupedRoot(indexed: Map<string, Input>) {
  const groups = new Map<string, Map<string, Input>>();
  for (const path of indexed.keys()) {
    if (!/(^|\/)level\.dat$/.test(path)) continue;
    if (groups.size === maxRoots) throw Error('发现超过 128 个世界，请选择较小的存档目录');
    groups.set(prefixOf(path), new Map());
  }
  for (const [path, entry] of indexed) {
    const dir = belongsTo(indexed, path);
    if (dir !== undefined) groups.get(dir)?.set(path.slice(dir.length), entry);
  }
  return groups;
}

async function inspect(
  files: File[],
  signal: AbortSignal,
  progress: Progress,
  budget: { levels: number; entries: number },
): Promise<WorldChoice[]> {
  const indexed = await indexSource(files, signal, progress);
  try {
    const selected = selectedArchiveRoot(files, indexed.files);
    budget.entries += selected.size;
    if (budget.entries > sourceLimits.entries) throw Error('合计超过 65,536 个条目，请缩小范围');
    const roots = groupedRoot(selected);
    if (!roots.size) throw Error('缺少 level.dat，请选择完整世界目录、.zip 或 .mcworld');
    const choices: WorldChoice[] = [];
    for (const [root, contents] of roots) {
      signal.throwIfAborted();
      const label = root.split('/').at(-2) || files[0]!.name;
      const java = [...contents.keys()].some((k) =>
        /^(?:dimensions\/minecraft\/overworld\/)?region\/r\.-?\d+\.-?\d+\.mca$/.test(k),
      );
      const db = [...contents.keys()].some((k) => k.startsWith('db/'));
      const source = files[0]!;
      let group = files;
      if (roots.size > 1) {
        if (indexed.archive) {
          const part = new File([source], source.name, {
            type: source.type,
            lastModified: source.lastModified,
          });
          archives.set(part, root);
          group = [part];
        } else group = Array.from(contents.values(), (entry) => entry.file!);
      }
      const row: WorldChoice = {
        label,
        root: root || source.name,
        version: '',
        platform: java ? 'java' : db ? 'bedrock' : 'unknown',
        files: group,
      };
      const level = contents.get('level.dat')!;
      try {
        if (java === db) throw Error('无法唯一判断平台，请核对 region 或 db 目录');
        if (!level.size || level.size > sourceLimits.level)
          throw Error('level.dat 为空或超过 4 MiB');
        if (budget.levels + level.size > 32 * 1024 * 1024)
          throw Error('元数据超过 32 MiB，请选择更小的目录');
        budget.levels += level.size;
        const info = await readLevel(await level.read(signal), java, signal, []);
        row.label = info.name || label;
        row.version = info.version;
      } catch (error) {
        signal.throwIfAborted();
        row.issue = error instanceof Error ? error.message : String(error);
      }
      choices.push(row);
    }
    return choices;
  } finally {
    await indexed.close();
  }
}

/** Enumerate only a caller-provided file grant. No persistent filesystem lookup. */
export async function discoverWorlds(
  files: File[],
  signal: AbortSignal,
  progress: Progress = () => {},
): Promise<WorldChoice[]> {
  signal.throwIfAborted();
  if (!files.length || files.length > sourceLimits.entries)
    throw Error('请在所选目录内提供 1 至 65,536 个文件');
  const budget = { levels: 0, entries: 0 };
  if (files.length === 1) return inspect(files, signal, progress, budget);
  const directories = files.filter((f) => !isZip(f));
  const found = directories.some((f) => f.name === 'level.dat')
    ? await inspect(directories, signal, progress, budget)
    : [];
  const archives = files.filter(
    (f) =>
      isZip(f) && !found.some((c) => c.root && (f.webkitRelativePath || f.name).startsWith(c.root)),
  );
  if (!found.length && !archives.length)
    throw Error('所选位置未找到 level.dat 或世界归档，请检查选择的目录');
  if (found.length + archives.length > maxRoots) throw Error('存档超过 128 份，请缩小选择范围');
  for (const file of archives) {
    signal.throwIfAborted();
    try {
      found.push(...(await inspect([file], signal, progress, budget)));
    } catch (error) {
      signal.throwIfAborted();
      found.push({
        label: file.name,
        root: file.webkitRelativePath || file.name,
        version: '',
        platform: 'unknown',
        files: [file],
        issue: error instanceof Error ? error.message : String(error),
      });
    }
    if (found.length > maxRoots || budget.entries > sourceLimits.entries)
      throw Error('所选位置包含过多世界或文件，请缩小范围');
  }
  return found;
}
