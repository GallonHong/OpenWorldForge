// Three-layer verification for Arnis outputs:
// 1. cli_started  2. files_found  3. semantic_readback
// Reuses workspace nbtify and @zip.js/zip.js via relative path (no package.json changes).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync, inflateSync } from 'node:zlib';
import { extractTerrainColumnsFromBlocks } from './columns.mjs';
import { decodeBedrockLevelDb, DEFAULT_MCWORLD_LIMITS } from './bedrock-db.mjs';
import { canonicalizeBlockState, computeCanonicalBlockDigest } from './diff.mjs';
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
  const palette = blockStates.palette.map((entry) => {
    if (typeof entry === 'string') return { id: entry, states: {} };
    const id = String(entry?.Name ?? 'minecraft:air');
    const rawProps =
      entry?.Properties && typeof entry.Properties === 'object' ? entry.Properties : {};
    return { id, states: rawProps };
  });
  if (palette.length === 1 && isAirId(palette[0].id)) return [];

  const blocks = [];
  const onlyNonAir = options.onlyNonAir ?? true;
  if (palette.length === 1) {
    const entry = palette[0];
    if (onlyNonAir && isAirId(entry.id)) return [];
    for (let i = 0; i < 4096; i++) {
      blocks.push([
        chunkX * 16 + (i & 15),
        sectionY * 16 + ((i >> 8) & 15),
        chunkZ * 16 + ((i >> 4) & 15),
        entry.id,
        entry.states,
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
    const entry = palette[palIdx];
    if (entry === undefined) {
      throw new Error(`区块 (${chunkX}, ${chunkZ}) 子区块 Y=${sectionY} 调色板索引越界：${palIdx}`);
    }
    if (onlyNonAir && isAirId(entry.id)) continue;
    blocks.push([
      chunkX * 16 + (i & 15),
      sectionY * 16 + ((i >> 8) & 15),
      chunkZ * 16 + ((i >> 4) & 15),
      entry.id,
      entry.states,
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
    if (options.onBlockEntity && Array.isArray(parsed.block_entities)) {
      for (const entity of parsed.block_entities) options.onBlockEntity(entity);
    }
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
  const wantBlocks = Boolean(options.collectBlocks || options.canonicalDigest);
  for (const name of regionFiles) {
    const full = join(regionDir, name);
    const buf = readFileSync(full);
    fileDigests[`region/${name}`] = sha256Hex(buf);
    const summary = await decodeMcaBuffer(buf, name, {
      collectBlocks: wantColumns || wantBlocks,
      maxChunks: options.maxChunksPerRegion ?? 1024,
      onBlockEntity: options.onBlockEntity,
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
    if (wantColumns || wantBlocks) {
      // A single city region can exceed V8's function argument limit.
      for (const block of summary.blocks) collectedBlocks.push(block);
      for (const key of summary.loadedColumns) loadedColumns.add(key);
    }
  }

  evidence.semantic_readback = totalChunks > 0 && totalNonAir > 0;
  evidence.metadata_readable = Boolean(levelInfo.levelName || levelInfo.dataVersion !== null);
  evidence.blocks_readable = evidence.semantic_readback;
  evidence.landmark_verified = false;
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
    collectedBlocks: options.collectBlocks ? collectedBlocks : undefined,
    canonicalDigest:
      wantBlocks || wantColumns ? computeCanonicalBlockDigest(collectedBlocks) : undefined,
  };
}

/**
 * Verify a Bedrock Edition .mcworld archive with full read-only LevelDB SubChunk v8/v9 decoding.
 * Enforces ZIP entry count and expanded size budgets and rejects path traversal.
 */
export async function verifyBedrockWorld(mcworldPath, options = {}) {
  const nbt = await loadNbtify();
  const zip = await loadZipJs();
  const limits = { ...DEFAULT_MCWORLD_LIMITS, ...(options.limits ?? {}) };
  const evidence = {
    cli_started: Boolean(options.cliStarted),
    files_found: false,
    semantic_readback: false,
    metadata_readable: false,
    blocks_readable: false,
    landmark_verified: false,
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

  let entries = [];
  let levelNameTxt = null;
  let levelDatBytes = null;
  const dbFiles = [];
  const dbBuffers = {};
  let expandedBytes = 0;

  let reader;
  try {
    reader = new zip.ZipReader(new zip.Uint8ArrayReader(new Uint8Array(bytes)));
    entries = await reader.getEntries();
    if (entries.length > limits.maxZipEntries) {
      throw new Error(`ZIP 条目数 ${entries.length} 超过预算 ${limits.maxZipEntries}`);
    }
    for (const entry of entries) {
      const name = entry.filename.replaceAll('\\', '/');
      if (name.includes('\0') || name.split('/').includes('..') || name.startsWith('/')) {
        throw new Error(`ZIP 包含非法路径穿越条目：${name}`);
      }
      if (entry.directory) continue;
      if (entry.uncompressedSize > limits.maxEntryBytes) {
        throw new Error(`ZIP 条目 ${name} 解压大小 ${entry.uncompressedSize} 超过上限`);
      }
      if (name === 'levelname.txt' || name === 'level.dat' || name.startsWith('db/')) {
        const raw = await entry.getData(new zip.Uint8ArrayWriter());
        expandedBytes += raw.byteLength;
        if (expandedBytes > limits.maxTotalExpandedBytes) {
          throw new Error(`ZIP 展开总大小超过预算 ${limits.maxTotalExpandedBytes} 字节`);
        }
        const buf = Buffer.from(raw);
        if (name === 'levelname.txt') levelNameTxt = buf.toString('utf8').trim();
        else if (name === 'level.dat') levelDatBytes = buf;
        else if (name.startsWith('db/')) {
          dbFiles.push(name);
          if (/\.(ldb|sst|log)$/i.test(name)) {
            dbBuffers[name] = buf;
          }
        }
      }
    }
  } catch (err) {
    return {
      ok: false,
      format: 'bedrock',
      mcworldPath,
      bytes: bytes.byteLength,
      sha256: fileSha256,
      evidence,
      error: `ZIP 读取失败：${err.message}`,
    };
  } finally {
    if (reader) await reader.close().catch(() => {});
  }

  let levelDat = null;
  let levelError = null;
  if (levelDatBytes && levelDatBytes.byteLength > 8) {
    try {
      const storageHeaderVersion = levelDatBytes.readUInt32LE(0);
      const declaredLength = levelDatBytes.readUInt32LE(4);
      if (8 + declaredLength > levelDatBytes.byteLength) {
        throw new Error(`level.dat 声明长度 ${declaredLength} 超出实际字节`);
      }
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
      evidence.metadata_readable = true;
    } catch (err) {
      levelError = err.message;
    }
  } else {
    levelError = '缺少有效的 Bedrock level.dat（长度不足 8 字节）';
  }

  const hasCurrent = dbFiles.includes('db/CURRENT');
  const hasManifest = dbFiles.some((f) => /^db\/MANIFEST-\d+/.test(f));
  const ldbCount = dbFiles.filter((f) => /\.(ldb|sst|log)$/i.test(f)).length;

  let decodedDb = null;
  let dbDecodeError = null;
  const wantBlocks = Boolean(
    options.collectBlocks || options.canonicalDigest || options.extractColumns,
  );
  if (hasCurrent && ldbCount > 0) {
    try {
      decodedDb = await decodeBedrockLevelDb(dbBuffers, nbt, {
        onBlockEntity: options.onBlockEntity,
        limits,
        collectBlocks: wantBlocks,
      });
      if (decodedDb.subchunksDecoded > 0) {
        evidence.blocks_readable = true;
      }
    } catch (err) {
      dbDecodeError = err.message;
    }
  } else {
    dbDecodeError = !hasCurrent ? '缺少 db/CURRENT' : '缺少 db/*.ldb 或 *.log 数据文件';
  }

  evidence.semantic_readback = Boolean(evidence.metadata_readable && evidence.blocks_readable);
  const canonicalDigest =
    decodedDb && options.canonicalDigest ? computeCanonicalBlockDigest(decodedDb.blocks) : null;
  const paletteCounts = decodedDb?.paletteCounts ?? {};
  const outputDigest = sha256Hex(
    JSON.stringify({
      format: 'bedrock',
      levelName: levelDat?.levelName ?? levelNameTxt,
      hasCurrent,
      hasManifest,
      ldbCount,
      subchunksDecoded: decodedDb?.subchunksDecoded ?? 0,
      nonAirBlocks: decodedDb?.nonAirBlocks ?? 0,
      paletteCounts,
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
    expandedBytes,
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
    subchunkDecoded: evidence.blocks_readable,
    dbDecodeError,
    totals: decodedDb
      ? {
          chunks: decodedDb.chunksDecoded,
          subchunks: decodedDb.subchunksDecoded,
          nonAirBlocks: decodedDb.nonAirBlocks,
          extraLayerBlocks: decodedDb.extraLayerBlocks,
          signedMinY: decodedDb.signedMinY,
          uniqueBlockIds: Object.keys(paletteCounts).length,
          bounds: decodedDb.bounds,
        }
      : null,
    features: decodedDb ? summarizePaletteFeatures(paletteCounts) : null,
    topBlocks: Object.entries(paletteCounts).slice(0, 20),
    warnings: decodedDb?.warnings ?? [],
    blocks: options.collectBlocks && decodedDb ? decodedDb.blocks : undefined,
    canonicalDigest,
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
