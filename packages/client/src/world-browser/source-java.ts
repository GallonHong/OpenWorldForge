import { chunkKey, locateWorldCoord } from './coords';
import { sliceFile, sourceLimits, SourceChanged, type Input } from './source-input';

export interface WorldChunkRead {
  chunk: [number, number];
  status: 'loaded' | 'ungenerated' | 'corrupted';
  record?: Uint8Array;
  diagnostic?: string;
}

export interface SurfaceRegion {
  region: [number, number];
  /** Occupied header slots, including malformed records that need diagnostics. */
  chunks: [number, number][];
  fingerprint: string;
  diagnostic?: string;
}

export async function inspectJavaRegion(
  input: Input | undefined,
  region: [number, number],
  levelDigest: string,
  digest: (bytes: Uint8Array) => Promise<string>,
  signal: AbortSignal,
): Promise<SurfaceRegion> {
  const file = input?.file ?? (await input?.openRegion?.(signal));
  if (!input || !file || input.size !== file.size || input.stamp !== file.lastModified)
    throw new SourceChanged(file?.name ?? 'region');
  const chunks: [number, number][] = [];
  const hashes: string[] = [];
  let diagnostic: string | undefined;
  // Keep hashes independent of directory and timestamps. Avoid materialising
  // an entire region, and do not evict the active browser's header/record LRUs.
  const stride = 4 * 1024 * 1024;
  for (let start = 0; start < file.size; start += stride) {
    const bytes = await sliceFile(file, start, Math.min(file.size, start + stride), signal);
    if (start === 0 && bytes.length >= 8192) {
      const { loc, overlap } = parseHeader(bytes.subarray(0, 8192));
      for (let slot = 0; slot < 1024; slot++) {
        const word = loc.getUint32(4 * slot);
        if (!word) continue;
        chunks.push([region[0] * 32 + (slot % 32), region[1] * 32 + Math.floor(slot / 32)]);
        const offset = word >>> 8,
          count = word & 255;
        if (overlap.has(slot) || offset < 2 || !count || (offset + count) * 4096 > file.size)
          diagnostic = '部分区块扇区越界或重叠';
      }
    }
    hashes.push(await digest(bytes));
    signal.throwIfAborted();
  }
  if (file.size < 8192) diagnostic = '区域表头不足 8 KiB';
  const fingerprint = await digest(
    new TextEncoder().encode(
      // v2 includes numeric 1.12 sections, even when level.dat has been upgraded.
      JSON.stringify(['java-overworld-v2', levelDigest, region, file.size, hashes]),
    ),
  );
  signal.throwIfAborted();
  return { region, chunks, fingerprint, ...(diagnostic ? { diagnostic } : {}) };
}

interface Header {
  loc: DataView;
  overlap: Set<number>;
}
function parseHeader(bytes: Uint8Array): Header {
  const loc = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const overlap = new Set<number>();
  // A malformed slot cannot turn another chunk's sectors into a second valid record.
  const ranges = [];
  for (let i = 0; i < 1024; i++) {
    const item = loc.getUint32(i * 4);
    if (item && item & 255) ranges.push({ i, start: item >>> 8, end: (item >>> 8) + (item & 255) });
  }
  ranges.sort((a, b) => a.start - b.start);
  let prev;
  for (const row of ranges) {
    if (prev && prev.end > row.start) {
      overlap.add(prev.i);
      overlap.add(row.i);
    }
    if (!prev || row.end > prev.end) prev = row;
  }
  return { loc, overlap };
}

export function javaReader(regions: Map<string, Input>) {
  const headers = new Map<string, Header>();
  const records = new Map<string, Uint8Array>();
  let bytes = 0,
    peakBytes = 0,
    evictions = 0;
  function cacheStats() {
    return { headers: headers.size, records: records.size, bytes, peakBytes, evictions };
  }
  function touch<T>(cache: Map<string, T>, key: string) {
    const value = cache.get(key);
    if (value) {
      cache.delete(key);
      cache.set(key, value);
    }
    return value;
  }
  function store(key: string, record: Uint8Array) {
    if (records.has(key)) return;
    while (
      records.size >= sourceLimits.records ||
      bytes + record.length > sourceLimits.recordBytes
    ) {
      const first = records.keys().next().value!;
      bytes -= records.get(first)!.length;
      records.delete(first);
      evictions++;
    }
    records.set(key, record);
    bytes += record.length;
    peakBytes = Math.max(peakBytes, bytes);
  }
  async function readWindow(x: number, z: number, signal: AbortSignal): Promise<WorldChunkRead[]> {
    signal.throwIfAborted();
    if (![x, z].every((n) => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647))
      throw new Error('地图坐标须为 32 位整数');
    // The standalone coordinator CLI also imports this barrel, without the desktop fixture loader.
    const { regionInput } = await import('../voxels');
    const center = locateWorldCoord(x, z);
    const out: WorldChunkRead[] = [];
    const groups = new Map<
      string,
      { base: [number, number]; rows: { index: number; slot: number }[] }
    >();
    for (let cz = center.chunkZ - 1; cz <= center.chunkZ + 1; cz++)
      for (let cx = center.chunkX - 1; cx <= center.chunkX + 1; cx++) {
        const { regionFile, regionX, regionZ } = locateWorldCoord(cx * 16, cz * 16);
        const i = out.length;
        out.push({ chunk: [cx, cz], status: 'ungenerated' });
        const group = groups.get(regionFile) ?? {
          base: [regionX * 32, regionZ * 32] as [number, number],
          rows: [] as { index: number; slot: number }[],
        };
        group.rows.push({ index: i, slot: cx - group.base[0] + 32 * (cz - group.base[1]) });
        groups.set(regionFile, group);
      }
    // Check each regional handle once. Read at most nine checked sectors
    // concurrently within that same file, preserving the native slot order.
    // Moving across region boundaries does not inflate four archives at once.
    for (const [name, { base, rows }] of groups) {
      const entry = regions.get(name);
      if (!entry) continue;
      signal.throwIfAborted();
      const fail = (index: number, error: unknown) => {
        signal.throwIfAborted();
        if (error instanceof SourceChanged || error instanceof DOMException)
          throw new SourceChanged(name);
        const chunk = out[index]!.chunk;
        out[index] = {
          chunk,
          status: 'corrupted',
          diagnostic:
            name +
            ' [' +
            chunk.join(', ') +
            ']：' +
            (error instanceof Error ? error.message : '读取失败'),
        };
      };
      try {
        const file = entry.file ?? (await entry.openRegion?.(signal));
        if (!file || entry.size !== file.size || entry.stamp !== file.lastModified)
          throw new SourceChanged(name);
        if (file.size < 8192) throw Error('区域表头不足 8 KiB');
        let header = touch(headers, name);
        if (!header) {
          header = parseHeader(await sliceFile(file, 0, 8192, signal));
          signal.throwIfAborted();
          headers.set(name, header);
          if (headers.size > sourceLimits.headers) {
            headers.delete(headers.keys().next().value!);
            evictions++;
          }
        } else await sliceFile(file, 0, 1, signal);
        const { loc, overlap } = header;
        await Promise.all(
          rows.map(async ({ index, slot }) => {
            try {
              if (!loc.getUint32(slot * 4)) return;
              if (overlap.has(slot)) throw Error('区块扇区重叠');
              const chunk = out[index]!.chunk,
                key = chunkKey(...chunk);
              const existing = touch(records, key);
              const record =
                existing ?? (await regionInput({ file, loc, slots: [slot], base }, slot)).bytes;
              signal.throwIfAborted();
              if (!existing) store(key, record);
              out[index] = { chunk, status: 'loaded', record: record.slice() };
            } catch (e) {
              fail(index, e);
            }
          }),
        );
      } catch (e) {
        for (const row of rows) fail(row.index, e);
      }
    }
    signal.throwIfAborted();
    return out;
  }
  return { readWindow, cacheStats };
}
