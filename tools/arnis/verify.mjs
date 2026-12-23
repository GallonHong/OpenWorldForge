// Three-layer verification for Arnis outputs:
// 1. cli_started  2. files_found  3. semantic_readback
// Reuses workspace nbtify and @zip.js/zip.js via relative path (no package.json changes).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync, inflateSync } from 'node:zlib';
import { extractTerrainColumnsFromBlocks } from './columns.mjs';
import { sha256Hex } from './validate.mjs';

const NBTIFY_ENTRY = new URL(
  '../../packages/client/node_modules/nbtify/dist/index.js',
  import.meta.url,
);
const ZIPJS_ENTRY = new URL(
  '../../packages/client/node_modules/@zip.js/zip.js/index.js',
  import.meta.url,
);

let cachedNbtify = null;
let cachedZipJs = null;

async function loadNbtify() {
  if (cachedNbtify) return cachedNbtify;
  cachedNbtify = await import(NBTIFY_ENTRY.href);
  return cachedNbtify;
}

async function loadZipJs() {
  if (cachedZipJs) return cachedZipJs;
  cachedZipJs = await import(ZIPJS_ENTRY.href);
  return cachedZipJs;
}

function toPlainNumber(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  if (value && typeof value.valueOf === 'function') {
    const v = value.valueOf();
    if (typeof v === 'number') return v;
    if (typeof v === 'bigint') return Number(v);
  }
  return Number(value);
}

function toBigInt(value) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return BigInt(Math.trunc(value));
  if (value && typeof value.valueOf === 'function') return BigInt(value.valueOf());
  return BigInt(value);
}

function unwrapCompound(nbtResult) {
  return nbtResult?.data ?? nbtResult;
}

export function isAirId(name) {
  return (
    !name ||
    name === 'minecraft:air' ||
    name === 'minecraft:cave_air' ||
    name === 'minecraft:void_air' ||
    name === 'minecraft:structure_void'
  );
}

/**
 * Decode a single Java 1.16+ non-spanning packed block_states section.
 */
export function unpackSectionBlocks(section, chunkX, chunkZ, options = {}) {
  const sectionY = toPlainNumber(section.Y);
  const blockStates = section.block_states;
  if (!blockStates || !Array.isArray(blockStates.palette) || blockStates.palette.length === 0) {
    return [];
  }
  const palette = blockStates.palette.map((entry) =>
    typeof entry === 'string' ? entry : String(entry?.Name ?? 'minecraft:air'),
  );
  if (palette.length === 1 && isAirId(palette[0])) return [];

  const blocks = [];
  const onlyNonAir = options.onlyNonAir ?? true;
  if (palette.length === 1) {
    const id = palette[0];
    if (onlyNonAir && isAirId(id)) return [];
    for (let i = 0; i < 4096; i++) {
      blocks.push([
        chunkX * 16 + (i & 15),
        sectionY * 16 + ((i >> 8) & 15),
        chunkZ * 16 + ((i >> 4) & 15),
        id,
      ]);
    }
    return blocks;
  }

  const rawData = blockStates.data;
  if (!rawData || typeof rawData.length !== 'number') {
    throw new Error(`区块 (${chunkX}, ${chunkZ}) 子区块 Y=${sectionY} 缺少 block_states.data`);
  }
  const bits = Math.max(4, Math.ceil(Math.log2(palette.length)));
  const perWord = Math.floor(64 / bits);
  const expectedWords = Math.ceil(4096 / perWord);
  if (rawData.length !== expectedWords) {
    throw new Error(
      `区块 (${chunkX}, ${chunkZ}) 子区块 Y=${sectionY} data 长度不匹配：期望 ${expectedWords}，实际 ${rawData.length}`,
    );
  }
  const mask = (1n << BigInt(bits)) - 1n;
  for (let i = 0; i < 4096; i++) {
    const wordIdx = Math.floor(i / perWord);
    const bitOffset = BigInt((i % perWord) * bits);
    const word = BigInt.asUintN(64, toBigInt(rawData[wordIdx]));
    const palIdx = Number((word >> bitOffset) & mask);
    const id = palette[palIdx];
    if (id === undefined) {
      throw new Error(`区块 (${chunkX}, ${chunkZ}) 子区块 Y=${sectionY} 调色板索引越界：${palIdx}`);
    }
    if (onlyNonAir && isAirId(id)) continue;
    blocks.push([
      chunkX * 16 + (i & 15),
      sectionY * 16 + ((i >> 8) & 15),
      chunkZ * 16 + ((i >> 4) & 15),
      id,
    ]);
  }
  return blocks;
}

/**
 * Decode an Anvil .mca region file buffer using 4 KiB sector table + zlib + nbtify.
 */
export async function decodeMcaBuffer(buffer, regionName = 'r.0.0.mca', options = {}) {
  const nbt = await loadNbtify();
  const maxChunks = options.maxChunks ?? 1024;
  if (buffer.byteLength < 8192) {
    throw new Error(`区域文件过小（< 8192 字节）：${regionName}`);
  }
  const blocks = [];
  const paletteCounts = new Map();
  let chunksDecoded = 0;
  let sectionsDecoded = 0;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const loadedColumns = new Set();

  for (let slot = 0; slot < 1024; slot++) {
    const entry = buffer.readUInt32BE(slot * 4);
    if (entry === 0) continue;
    const offset = (entry >>> 8) * 4096;
    const sectorBytes = (entry & 0xff) * 4096;
    if (offset < 8192 || sectorBytes === 0 || offset + sectorBytes > buffer.byteLength) {
      throw new Error(`区域 ${regionName} 扇区表 slot=${slot} 越界`);
    }
    const len = buffer.readUInt32BE(offset);
    if (len < 2 || len + 4 > sectorBytes) {
      throw new Error(`区域 ${regionName} slot=${slot} 区块长度无效：${len}`);
    }
    const codec = buffer[offset + 4];
    const payload = buffer.subarray(offset + 5, offset + 4 + len);
    let rawChunk;
    if (codec === 1) rawChunk = gunzipSync(payload);
    else if (codec === 2) rawChunk = inflateSync(payload);
    else if (codec === 3) rawChunk = payload;
    else throw new Error(`区域 ${regionName} slot=${slot} 不支持的压缩编码：${codec}`);

    const parsed = unwrapCompound(
      await nbt.read(new Uint8Array(rawChunk), {
        endian: 'big',
        compression: null,
        bedrockLevel: false,
      }),
    );
    const chunkX = toPlainNumber(parsed.xPos);
    const chunkZ = toPlainNumber(parsed.zPos);
    const sections = Array.isArray(parsed.sections) ? parsed.sections : [];
    for (let lx = 0; lx < 16; lx++) {
      for (let lz = 0; lz < 16; lz++) {
        loadedColumns.add(`${chunkX * 16 + lx},${chunkZ * 16 + lz}`);
      }
    }
    for (const section of sections) {
      if (!section?.block_states) continue;
      sectionsDecoded += 1;
      const list = unpackSectionBlocks(section, chunkX, chunkZ, { onlyNonAir: true });
      for (const b of list) {
        const [x, y, z, id] = b;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        minZ = Math.min(minZ, z);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
        maxZ = Math.max(maxZ, z);
        paletteCounts.set(id, (paletteCounts.get(id) ?? 0) + 1);
        if (options.collectBlocks) {
          blocks.push(b);
        }
      }
    }
    chunksDecoded += 1;
    if (chunksDecoded >= maxChunks) break;
  }

  return {
    regionName,
    chunksDecoded,
    sectionsDecoded,
    nonAirBlocks: [...paletteCounts.values()].reduce((s, n) => s + n, 0),
    bounds: minX === Infinity ? null : { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
    paletteCounts: Object.fromEntries([...paletteCounts.entries()].sort((a, b) => b[1] - a[1])),
    blocks: options.collectBlocks ? blocks : [],
    loadedColumns,
  };
}

function summarizePaletteFeatures(paletteCounts) {
  let water = 0;
  let roads = 0;
  let buildings = 0;
  let grassOrGround = 0;
  for (const [id, count] of Object.entries(paletteCounts)) {
    if (/water/i.test(id)) water += count;
    if (
      /(asphalt|gray_concrete|black_concrete|light_gray_concrete|cobblestone|stone_bricks|smooth_stone)/i.test(
        id,
      )
    ) {
      roads += count;
    }
    if (/(bricks|terracotta|planks|glass|quartz|white_concrete|sandstone|iron_block)/i.test(id)) {
      buildings += count;
    }
    if (/(grass_block|dirt|sand|gravel|stone|deepslate|mud|clay)/i.test(id)) {
      grassOrGround += count;
    }
  }
  return { water, roads, buildings, grassOrGround };
}

/**
 * Verify a Java Edition world directory produced by Arnis (or synthetic test fixture).
 */
export async function verifyJavaWorld(worldDir, options = {}) {
  const nbt = await loadNbtify();
  const levelDatPath = join(worldDir, 'level.dat');
  const regionDir = join(worldDir, 'region');
  const evidence = {
    cli_started: Boolean(options.cliStarted),
    files_found: false,
    semantic_readback: false,
  };

  if (!existsSync(levelDatPath) || !existsSync(regionDir)) {
    return {
      ok: false,
      format: 'java',
      worldDir,
      evidence,
      error: '缺少 level.dat 或 region/ 目录',
    };
  }
  const regionFiles = readdirSync(regionDir)
    .filter((f) => /^r\.-?\d+\.-?\d+\.mca$/.test(f))
    .sort();
  if (regionFiles.length === 0) {
    return {
      ok: false,
      format: 'java',
      worldDir,
      evidence,
      error: 'region/ 目录中没有 r.X.Z.mca 区域文件',
    };
  }
  evidence.files_found = true;

  const levelRaw = readFileSync(levelDatPath);
  const levelNbt = unwrapCompound(
    await nbt.read(new Uint8Array(gunzipSync(levelRaw)), {
      endian: 'big',
      compression: null,
      bedrockLevel: false,
    }),
  );
  const levelData = levelNbt?.Data ?? levelNbt;
  const levelInfo = {
    levelName: String(levelData?.LevelName ?? ''),
    dataVersion: levelData?.DataVersion !== undefined ? toPlainNumber(levelData.DataVersion) : null,
    spawn:
      levelData?.SpawnX !== undefined
        ? [
            toPlainNumber(levelData.SpawnX),
            toPlainNumber(levelData.SpawnY),
            toPlainNumber(levelData.SpawnZ),
          ]
        : null,
  };

  const combinedPalette = new Map();
  const collectedBlocks = [];
  const loadedColumns = new Set();
  const regionSummaries = [];
  let totalChunks = 0;
  let totalSections = 0;
  let totalNonAir = 0;
  const fileDigests = { 'level.dat': sha256Hex(levelRaw) };
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const wantColumns = Boolean(options.extractColumns);
  for (const name of regionFiles) {
    const full = join(regionDir, name);
    const buf = readFileSync(full);
    fileDigests[`region/${name}`] = sha256Hex(buf);
    const summary = await decodeMcaBuffer(buf, name, {
      collectBlocks: wantColumns,
      maxChunks: options.maxChunksPerRegion ?? 1024,
    });
    regionSummaries.push({
      file: name,
      bytes: buf.byteLength,
      chunksDecoded: summary.chunksDecoded,
      sectionsDecoded: summary.sectionsDecoded,
      nonAirBlocks: summary.nonAirBlocks,
      bounds: summary.bounds,
    });
    totalChunks += summary.chunksDecoded;
    totalSections += summary.sectionsDecoded;
    totalNonAir += summary.nonAirBlocks;
    for (const [id, count] of Object.entries(summary.paletteCounts)) {
      combinedPalette.set(id, (combinedPalette.get(id) ?? 0) + count);
    }
    if (summary.bounds) {
      minX = Math.min(minX, summary.bounds.min[0]);
      minY = Math.min(minY, summary.bounds.min[1]);
      minZ = Math.min(minZ, summary.bounds.min[2]);
      maxX = Math.max(maxX, summary.bounds.max[0]);
      maxY = Math.max(maxY, summary.bounds.max[1]);
      maxZ = Math.max(maxZ, summary.bounds.max[2]);
    }
    if (wantColumns) {
      // A single city region can exceed V8's function argument limit.
      for (const block of summary.blocks) collectedBlocks.push(block);
      for (const key of summary.loadedColumns) loadedColumns.add(key);
    }
  }

  evidence.semantic_readback = totalChunks > 0 && totalNonAir > 0;
  const paletteCounts = Object.fromEntries(
    [...combinedPalette.entries()].sort((a, b) => b[1] - a[1]),
  );

  let columnSample = null;
  if (wantColumns && minX !== Infinity) {
    const colOrigin = options.columnOrigin ?? [minX, minZ];
    const colSize = options.columnSize ?? [
      Math.min(64, maxX - colOrigin[0] + 1),
      Math.min(64, maxZ - colOrigin[1] + 1),
    ];
    columnSample = extractTerrainColumnsFromBlocks(collectedBlocks, colOrigin, colSize, {
      loadedColumns,
    });
  }

  const outputDigest = sha256Hex(
    JSON.stringify({
      format: 'java',
      levelName: levelInfo.levelName,
      totalChunks,
      totalNonAir,
      paletteCounts,
    }),
  );

  return {
    ok: evidence.semantic_readback,
    format: 'java',
    worldDir,
    evidence,
    level: levelInfo,
    regions: regionSummaries,
    totals: {
      regionFiles: regionFiles.length,
      chunks: totalChunks,
      sections: totalSections,
      nonAirBlocks: totalNonAir,
      uniqueBlockIds: combinedPalette.size,
      bounds: minX === Infinity ? null : { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
    },
    features: summarizePaletteFeatures(paletteCounts),
    topBlocks: Object.entries(paletteCounts).slice(0, 20),
    fileDigests,
    outputDigest,
    columnSample,
  };
}

/**
 * Verify a Bedrock Edition .mcworld archive.
 * Reads ZIP entries, levelname.txt, and little-endian level.dat NBT via workspace packages.
 * Honestly reports that full LevelDB subchunk voxel decoding is not yet wired into this CLI.
 */
export async function verifyBedrockWorld(mcworldPath, options = {}) {
  const nbt = await loadNbtify();
  const zip = await loadZipJs();
  const evidence = {
    cli_started: Boolean(options.cliStarted),
    files_found: false,
    semantic_readback: false,
  };

  if (!existsSync(mcworldPath) || !statSync(mcworldPath).isFile()) {
    return {
      ok: false,
      format: 'bedrock',
      mcworldPath,
      evidence,
      error: `未找到 .mcworld 文件：${mcworldPath}`,
    };
  }
  const bytes = readFileSync(mcworldPath);
  const fileSha256 = sha256Hex(bytes);
  evidence.files_found = true;

  const reader = new zip.ZipReader(new zip.Uint8ArrayReader(new Uint8Array(bytes)));
  let entries = [];
  let levelNameTxt = null;
  let levelDatBytes = null;
  const dbFiles = [];
  try {
    entries = await reader.getEntries();
    for (const entry of entries) {
      const name = entry.filename.replaceAll('\\', '/');
      if (name === 'levelname.txt' && !entry.directory) {
        const raw = await entry.getData(new zip.Uint8ArrayWriter());
        levelNameTxt = Buffer.from(raw).toString('utf8').trim();
      } else if (name === 'level.dat' && !entry.directory) {
        const raw = await entry.getData(new zip.Uint8ArrayWriter());
        levelDatBytes = Buffer.from(raw);
      } else if (name.startsWith('db/') && !entry.directory) {
        dbFiles.push(name);
      }
    }
  } finally {
    await reader.close();
  }

  let levelDat = null;
  let levelError = null;
  if (levelDatBytes && levelDatBytes.byteLength > 8) {
    try {
      const storageHeaderVersion = levelDatBytes.readUInt32LE(0);
      const declaredLength = levelDatBytes.readUInt32LE(4);
      const payload = levelDatBytes.subarray(8, 8 + declaredLength);
      const parsed = unwrapCompound(
        await nbt.read(new Uint8Array(payload), {
          endian: 'little',
          compression: null,
          bedrockLevel: false,
        }),
      );
      levelDat = {
        storageHeaderVersion,
        declaredLength,
        levelName: parsed?.LevelName !== undefined ? String(parsed.LevelName) : null,
        storageVersion:
          parsed?.StorageVersion !== undefined ? toPlainNumber(parsed.StorageVersion) : null,
        spawn:
          parsed?.SpawnX !== undefined
            ? [
                toPlainNumber(parsed.SpawnX),
                toPlainNumber(parsed.SpawnY),
                toPlainNumber(parsed.SpawnZ),
              ]
            : null,
      };
    } catch (err) {
      levelError = err.message;
    }
  } else {
    levelError = '缺少有效的 Bedrock level.dat（长度不足 8 字节）';
  }

  const hasCurrent = dbFiles.includes('db/CURRENT');
  const hasManifest = dbFiles.some((f) => /^db\/MANIFEST-\d+/.test(f));
  const ldbCount = dbFiles.filter((f) => /\.(ldb|sst|log)$/i.test(f)).length;

  evidence.semantic_readback = Boolean(levelDat && hasCurrent && ldbCount > 0);
  const outputDigest = sha256Hex(
    JSON.stringify({
      format: 'bedrock',
      levelName: levelDat?.levelName ?? levelNameTxt,
      hasCurrent,
      hasManifest,
      ldbCount,
    }),
  );

  return {
    ok: evidence.semantic_readback,
    format: 'bedrock',
    mcworldPath,
    bytes: bytes.byteLength,
    sha256: fileSha256,
    evidence,
    zipEntryCount: entries.length,
    levelNameTxt,
    levelDat,
    levelError,
    db: {
      totalFiles: dbFiles.length,
      hasCurrent,
      hasManifest,
      tableOrLogFiles: ldbCount,
      files: dbFiles.slice(0, 32),
    },
    subchunkDecoded: false,
    note: '已完成 ZIP 结构、levelname.txt、level.dat 小端 NBT 与 LevelDB 文件存在性回读；当前 Node CLI 尚未接入完整 LevelDB 子区块解码器。',
    outputDigest,
  };
}

/**
 * Resolve and verify either a Java world folder or a Bedrock .mcworld file.
 */
export async function verifyOutputTarget(targetPath, formatHint, options = {}) {
  const name = basename(targetPath).toLowerCase();
  const format = formatHint ?? (name.endsWith('.mcworld') ? 'bedrock' : 'java');
  if (format === 'bedrock') {
    return verifyBedrockWorld(targetPath, options);
  }
  return verifyJavaWorld(targetPath, options);
}

// Re-export helper for consumers checking workspace dependency path resolution.
export function workspaceReaderPaths() {
  return {
    nbtify: pathToFileURL(new URL(NBTIFY_ENTRY).pathname).href,
    zipJs: pathToFileURL(new URL(ZIPJS_ENTRY).pathname).href,
  };
}
