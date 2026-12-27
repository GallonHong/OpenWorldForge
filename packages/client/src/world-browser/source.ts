import type { WorldSourceDescriptor } from './types';
import {
  indexSource,
  sourceLimits,
  SourceChanged,
  type Input,
  type Progress,
} from './source-input';
import { inspectJavaRegion, javaReader, type SurfaceRegion } from './source-java';
import { readLevel } from './source-level';
import { archiveSelection, selectedArchiveRoot } from './world-discovery';

export type { WorldChunkRead } from './source-java';
export { sourceLimits } from './source-input';

export interface WorldSource extends ReturnType<typeof javaReader> {
  inspectRegion(region: [number, number], signal: AbortSignal): Promise<SurfaceRegion>;
  scanRecords: ReturnType<typeof javaReader>['readWindow'];
  descriptor: WorldSourceDescriptor;
  levelDigest: string;
  dataVersion?: number;
  dimensions: string[];
  spawn: [number, number];
  regions: [number, number][];
  warnings: string[];
  dbFiles?: Map<string, Uint8Array>;
  stagedDb?: boolean;
}

export async function digest(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}
function rootFiles(files: Map<string, Input>) {
  const levels = [...files.keys()].filter((path) => /(^|\/)level\.dat$/.test(path));
  if (levels.length !== 1)
    throw new Error(
      levels.length
        ? '发现多个世界根目录，请每次只选择一个世界'
        : '缺少 level.dat，请选择完整世界目录、.zip 或 .mcworld',
    );
  const prefix = levels[0]!.slice(0, -9);
  const root = new Map<string, Input>();
  for (const [path, item] of files) {
    if (path.startsWith(prefix)) root.set(path.slice(prefix.length), item);
    else if (/(^|\/)(db|region)\//.test(path))
      throw new Error('世界数据与 level.dat 不在同一根目录');
  }
  return root;
}
type Stage = (name: string, data: Uint8Array) => Promise<void>;
async function database(
  root: Map<string, Input>,
  signal: AbortSignal,
  progress: Progress,
  components: string[],
  verify: boolean,
  stage?: Stage,
) {
  const current = root.get('db/CURRENT');
  if (!current || current.size > 128) throw new Error('基岩 db/CURRENT 缺失或大小无效');
  const bytes = await current.read(signal);
  const manifest = new TextDecoder().decode(bytes).trim();
  if (!/^MANIFEST-\d+$/.test(manifest) || !root.get('db/' + manifest)?.size)
    throw new Error('db/CURRENT 未指向有效的 MANIFEST 清单');
  const selected = [...root]
    .filter(([path]) => path === 'db/' + manifest || /^db\/\d+\.(ldb|sst|log)$/.test(path))
    .sort(([a], [b]) => a.localeCompare(b));
  if (selected.length < 2) throw new Error('基岩 db/ 缺少 .ldb、.sst 或 .log 数据');
  if (selected.length + 1 > sourceLimits.dbCount) throw new Error('基岩数据库超过 4,096 个文件');
  let total = bytes.length;
  for (const [, file] of selected) {
    if (file.size > sourceLimits.dbFile) throw new Error('基岩数据库单文件超过 32 MiB');
    total += file.size;
  }
  if (total > sourceLimits.stagedDb) throw new Error('基岩数据库分段快照超过 256 MiB');
  // Avoid passing a large contiguous payload through WebView2. Non-desktop
  // consumers retain the same in-memory budget and source identity as before.
  const stagedDb = total > (stage ? sourceLimits.dbIpc : sourceLimits.db);
  const dbFiles = new Map<string, Uint8Array>();
  let loaded = 0;
  const entries: [string, Input][] = [['db/CURRENT', current], ...selected];
  const hashes = new Map<string, string>();
  for (const [path, file] of entries) {
    progress(`建立基岩只读快照 ${loaded} / ${total} 字节`);
    signal.throwIfAborted();
    const name = path.slice(3);
    const data = file === current ? bytes : await file.read(signal);
    const hash = await digest(data);
    hashes.set(path, hash);
    components.push(name, hash);
    if (stagedDb) await stage?.(name, data);
    else dbFiles.set(name, data);
    loaded += file.size;
  }
  if (verify) {
    for (const [path, file] of entries) {
      signal.throwIfAborted();
      if ((await digest(await file.read(signal))) !== hashes.get(path))
        throw new SourceChanged(path);
    }
  }
  return { dbFiles, stagedDb };
}

export async function openWorldSource(
  files: readonly File[],
  signal: AbortSignal,
  onProgress: Progress = () => {},
  stage?: Stage,
): Promise<WorldSource> {
  signal.throwIfAborted();
  onProgress('核对所选世界文件');
  const indexed = await indexSource(files, signal, onProgress);
  try {
    const root = rootFiles(selectedArchiveRoot(files, indexed.files));
    const level = root.get('level.dat')!;
    if (!level.size || level.size > sourceLimits.level)
      throw new Error('level.dat 为空或超过 4 MiB');
    if (root.has('level.dat_new') || root.has('level.dat.tmp') || root.has('db/CURRENT.tmp'))
      throw new Error('发现尚未完成的存档写入，请关闭游戏后选择稳定副本');
    const warnings: string[] = [];
    const dimensions = new Set(['overworld']);
    const regions: [number, number][] = [];
    const terrain = new Map<string, Input>();
    let modernOverworld: boolean | undefined;
    let db = false;
    for (const [path, input] of root) {
      if (path.startsWith('db/')) db = true;
      const match =
        /^(?:dimensions\/minecraft\/overworld\/)?region\/(r\.(-?\d+)\.(-?\d+)\.mca)$/.exec(path);
      if (match) {
        const modern = path.startsWith('dimensions/');
        if (modernOverworld !== undefined && modernOverworld !== modern)
          throw new Error('同时发现两套主世界区域目录，请选择单一来源');
        modernOverworld = modern;
        const x = Number(match[2]),
          z = Number(match[3]);
        if (
          match[1] !== `r.${x}.${z}.mca` ||
          [x, z].some((n) => !Number.isInteger(n) || n < -4194304 || n > 4194303)
        )
          throw new Error('Java 区域名称或坐标无效');
        terrain.set(match[1], input);
        regions.push([x, z]);
      }
      if (/^DIM-1\/region\/r\..+\.mca$/.test(path)) dimensions.add('nether');
      if (/^DIM1\/region\/r\..+\.mca$/.test(path)) dimensions.add('end');
      const custom = /^dimensions\/([^/]+)\/(.+)\/region\/r\..+\.mca$/.exec(path);
      if (custom && !match) dimensions.add(custom[1] + ':' + custom[2]);
    }
    const java = terrain.size > 0;
    regions.sort(([x, z], [a, b]) => x - a || z - b);
    if (java === db || (java && indexed.archive && !/\.zip$/i.test(files[0]!.name)))
      throw new Error('无法唯一识别世界，请检查 Java 主世界 region/*.mca 或基岩 db/ 目录');
    if (root.has('session.lock') || root.has('db/LOCK'))
      warnings.push('发现锁文件，无法判断游戏是否正在运行。请仅使用已关闭的存档或导出副本');
    if (!java && !indexed.archive)
      warnings.push(
        '基岩目录使用所选文件的只读快照，浏览器无法核验系统文件锁，请关闭游戏或改用 .mcworld',
      );
    const raw = await level.read(signal);
    const meta = await readLevel(raw, java, signal, warnings).catch((error) => {
      signal.throwIfAborted();
      throw new Error('level.dat 解析失败：' + String(error));
    });
    const components = [await digest(raw)];
    const databaseInput = java
      ? undefined
      : await database(root, signal, onProgress, components, !indexed.archive, stage);
    if (databaseInput) {
      if (!indexed.archive && (await digest(await level.read(signal))) !== components[0])
        throw new SourceChanged('level.dat');
    } else {
      // Provisional source identity: do not read every region or chunk just to open the map.
      for (const [name, input] of [...terrain].sort(([a], [b]) => a.localeCompare(b)))
        components.push(name, String(input.size), String(input.stamp));
    }
    const selected = archiveSelection(files);
    if (selected !== undefined) components.push('selected-archive-root', selected);
    const sourceId = await digest(new TextEncoder().encode(JSON.stringify(components)));
    const descriptor: WorldSourceDescriptor = {
      sourceId,
      displayName: meta.name || '未命名世界',
      platform: java ? 'java' : indexed.archive ? 'mcworld' : 'bedrock_dir',
      version: meta.version,
      dimension: 'overworld',
      readOnly: true,
    };
    const reader = javaReader(terrain);
    const scanReader = javaReader(terrain);
    onProgress(java ? `已索引 ${terrain.size} 个主世界区域` : '已建立基岩只读快照');
    signal.throwIfAborted();
    return {
      descriptor,
      levelDigest: components[0]!,
      dataVersion: meta.dataVersion,
      dimensions: [...dimensions],
      spawn: meta.spawn,
      regions,
      warnings,
      ...databaseInput,
      cacheStats: reader.cacheStats,
      scanRecords: scanReader.readWindow,
      inspectRegion(region, s) {
        return inspectJavaRegion(
          terrain.get(`r.${region[0]}.${region[1]}.mca`),
          region,
          components[0]!,
          digest,
          s,
        );
      },
      async readWindow(x, z, s) {
        s.throwIfAborted();
        if (!java) throw new Error('请通过基岩只读索引请求窗口');
        // The ZipReader uses an immutable File and checks every decompressed member.
        // Avoid inflating level.dat on every pan inside the same archive.
        const levelNow = indexed.archive ? raw : await level.read(s);
        if (raw.length !== levelNow.length || !levelNow.every((v, i) => raw[i] === v))
          throw new SourceChanged('level.dat');
        return reader.readWindow(x, z, s);
      },
    };
  } finally {
    await indexed.close();
    signal.throwIfAborted();
  }
}
