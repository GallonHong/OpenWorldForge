// Read-only Bedrock .mcworld LevelDB (SSTable + WAL) and SubChunk v8/v9 decoder.
// Uses only Node 24 stdlib (node:zlib) plus workspace nbtify via relative dynamic import.
// Never writes to disk or mutates player worlds.
import { inflateRawSync, inflateSync } from 'node:zlib';

const SSTABLE_FOOTER_SIZE = 48;
const SSTABLE_MAGIC = 0xdb4775248b80fb57n;
const WAL_BLOCK_SIZE = 32768;
const WAL_HEADER_SIZE = 7;

const VALID_BEDROCK_BITS = new Set([1, 2, 3, 4, 5, 6, 8, 16]);
const SUBCHUNK_TAG = 47;

export const DEFAULT_MCWORLD_LIMITS = Object.freeze({
  maxZipEntries: 4096,
  maxTotalExpandedBytes: 128 * 1024 * 1024,
  maxEntryBytes: 64 * 1024 * 1024,
  maxSubchunks: 8192,
  maxPaletteEntries: 4096,
});

function readVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result, nextOffset: pos };
    }
    shift += 7n;
    if (shift > 63n) {
      throw new Error(`LevelDB varint 溢出（offset=${offset}）`);
    }
  }
  throw new Error(`LevelDB varint 截断（offset=${offset}）`);
}

function readBlockHandle(buf, offset) {
  const off = readVarint(buf, offset);
  const sz = readVarint(buf, off.nextOffset);
  return {
    offset: Number(off.value),
    size: Number(sz.value),
    nextOffset: sz.nextOffset,
  };
}

function decompressLevelDbBlock(raw, type, limits) {
  if (type === 0) return raw;
  if (type === 2) {
    return inflateSync(raw, { maxOutputLength: limits.maxEntryBytes });
  }
  if (type === 4) {
    return inflateRawSync(raw, { maxOutputLength: limits.maxEntryBytes });
  }
  throw new Error(
    `不支持的 LevelDB 块压缩类型：${type}（仅支持 0=无压缩、2=zlib、4=raw deflate；Snappy=1 需额外依赖）`,
  );
}

function parseLevelDbBlock(blockBuf) {
  if (blockBuf.length < 4) {
    throw new Error('LevelDB data/index block 截断（不足 4 字节）');
  }
  const numRestarts = blockBuf.readUInt32LE(blockBuf.length - 4);
  const limit = blockBuf.length - 4 - numRestarts * 4;
  if (limit < 0) {
    throw new Error('LevelDB block restart 表越界');
  }
  const entries = [];
  let pos = 0;
  let prevKey = Buffer.alloc(0);
  while (pos < limit) {
    const s = readVarint(blockBuf, pos);
    const ns = readVarint(blockBuf, s.nextOffset);
    const vl = readVarint(blockBuf, ns.nextOffset);
    const shared = Number(s.value);
    const nonShared = Number(ns.value);
    const valueLen = Number(vl.value);
    pos = vl.nextOffset;
    if (shared > prevKey.length || pos + nonShared + valueLen > limit) {
      throw new Error(`LevelDB block 条目截断或共享前缀越界（pos=${pos}）`);
    }
    const key = Buffer.concat([
      prevKey.subarray(0, shared),
      blockBuf.subarray(pos, pos + nonShared),
    ]);
    pos += nonShared;
    const value = blockBuf.subarray(pos, pos + valueLen);
    pos += valueLen;
    prevKey = key;
    entries.push({ key, value });
  }
  return entries;
}

function readSstableBlock(tableBuf, handle, limits) {
  const end = handle.offset + handle.size;
  if (handle.offset < 0 || handle.size < 0 || end + 5 > tableBuf.length) {
    throw new Error(`LevelDB SSTable 块偏移越界（offset=${handle.offset}, size=${handle.size}）`);
  }
  const raw = tableBuf.subarray(handle.offset, end);
  const compressionType = tableBuf[end];
  // 4-byte masked CRC32C follows compressionType; integrity check left to caller/format bounds.
  return decompressLevelDbBlock(raw, compressionType, limits);
}

/**
 * Parse a LevelDB SSTable (.ldb / .sst) buffer into InternalKey entries.
 */
export function parseLevelDbTable(tableBuf, limits = DEFAULT_MCWORLD_LIMITS) {
  if (tableBuf.length < SSTABLE_FOOTER_SIZE) {
    throw new Error(`LevelDB SSTable 文件截断（${tableBuf.length} < ${SSTABLE_FOOTER_SIZE} 字节）`);
  }
  const footer = tableBuf.subarray(tableBuf.length - SSTABLE_FOOTER_SIZE);
  const magic = footer.readBigUInt64LE(SSTABLE_FOOTER_SIZE - 8);
  if (magic !== SSTABLE_MAGIC) {
    throw new Error(`LevelDB SSTable footer 魔数无效：0x${magic.toString(16)}`);
  }
  const metaHandle = readBlockHandle(footer, 0);
  const indexHandle = readBlockHandle(footer, metaHandle.nextOffset);
  const indexBlock = readSstableBlock(tableBuf, indexHandle, limits);
  const indexEntries = parseLevelDbBlock(indexBlock);

  const records = [];
  for (const idx of indexEntries) {
    const dataHandle = readBlockHandle(idx.value, 0);
    const dataBlock = readSstableBlock(tableBuf, dataHandle, limits);
    const kvs = parseLevelDbBlock(dataBlock);
    for (const kv of kvs) {
      if (kv.key.length < 8) {
        throw new Error('LevelDB InternalKey 长度不足 8 字节');
      }
      const userKey = kv.key.subarray(0, kv.key.length - 8);
      const trailer = kv.key.readBigUInt64LE(kv.key.length - 8);
      const seq = trailer >> 8n;
      const valueType = Number(trailer & 0xffn);
      records.push({ userKey, seq, valueType, value: kv.value });
    }
  }
  return records;
}

/**
 * Parse a LevelDB Write-Ahead Log (.log) buffer into InternalKey entries.
 */
export function parseLevelDbLog(logBuf) {
  const records = [];
  let blockOffset = 0;
  let pendingChunks = [];

  while (blockOffset < logBuf.length) {
    const blockEnd = Math.min(blockOffset + WAL_BLOCK_SIZE, logBuf.length);
    let pos = blockOffset;
    while (pos + WAL_HEADER_SIZE <= blockEnd) {
      const length = logBuf.readUInt16LE(pos + 4);
      const type = logBuf[pos + 6];
      if (type === 0 && length === 0) break; // Zero padding to end of block
      pos += WAL_HEADER_SIZE;
      if (pos + length > blockEnd) {
        throw new Error(`LevelDB WAL 记录截断（offset=${pos}, len=${length}）`);
      }
      const payload = logBuf.subarray(pos, pos + length);
      pos += length;
      if (type === 1) {
        pendingChunks = [payload];
      } else if (type === 2) {
        pendingChunks = [payload];
        continue;
      } else if (type === 3) {
        pendingChunks.push(payload);
        continue;
      } else if (type === 4) {
        pendingChunks.push(payload);
      } else {
        throw new Error(`LevelDB WAL 未知记录类型：${type}`);
      }
      const batch = Buffer.concat(pendingChunks);
      pendingChunks = [];
      if (batch.length < 12) continue;
      let seq = batch.readBigUInt64LE(0);
      const count = batch.readUInt32LE(8);
      let bp = 12;
      for (let i = 0; i < count; i++) {
        if (bp >= batch.length) throw new Error('LevelDB WriteBatch 截断');
        const valueType = batch[bp++];
        const kl = readVarint(batch, bp);
        bp = kl.nextOffset;
        const kLen = Number(kl.value);
        if (bp + kLen > batch.length) throw new Error('LevelDB WriteBatch key 截断');
        const userKey = batch.subarray(bp, bp + kLen);
        bp += kLen;
        let value = Buffer.alloc(0);
        if (valueType === 1) {
          const vl = readVarint(batch, bp);
          bp = vl.nextOffset;
          const vLen = Number(vl.value);
          if (bp + vLen > batch.length) throw new Error('LevelDB WriteBatch value 截断');
          value = batch.subarray(bp, bp + vLen);
          bp += vLen;
        }
        records.push({ userKey, seq: seq + BigInt(i), valueType, value });
      }
    }
    blockOffset += WAL_BLOCK_SIZE;
  }
  return records;
}

/**
 * Resolve latest live value per userKey respecting sequence numbers and deletions.
 */
export function resolveLatestRecords(allRecords) {
  const best = new Map();
  for (const rec of allRecords) {
    const keyHex = rec.userKey.toString('hex');
    const prev = best.get(keyHex);
    if (!prev || rec.seq > prev.seq || (rec.seq === prev.seq && rec.valueType === 0)) {
      best.set(keyHex, rec);
    }
  }
  const live = new Map();
  for (const [keyHex, rec] of best.entries()) {
    if (rec.valueType === 1) {
      live.set(keyHex, rec);
    }
  }
  return live;
}

// Lightweight little-endian NBT byte-length scanner used ONLY to slice sequential
// Bedrock palette compounds so workspace `nbtify` performs the actual NBT decoding.
function skipLeNbtPayload(buf, offset, tagType, depth = 0) {
  if (depth > 32) throw new Error('Bedrock 调色板 NBT 嵌套过深');
  let pos = offset;
  const need = (n) => {
    if (pos + n > buf.length)
      throw new Error(`Bedrock 调色板 NBT 截断（offset=${pos}, need=${n}）`);
  };
  switch (tagType) {
    case 1:
      need(1);
      return pos + 1;
    case 2:
      need(2);
      return pos + 2;
    case 3:
    case 5:
      need(4);
      return pos + 4;
    case 4:
    case 6:
      need(8);
      return pos + 8;
    case 7: {
      need(4);
      const len = buf.readInt32LE(pos);
      pos += 4;
      if (len < 0) throw new Error('Bedrock NBT ByteArray 长度为负');
      need(len);
      return pos + len;
    }
    case 8: {
      need(2);
      const len = buf.readUInt16LE(pos);
      pos += 2;
      need(len);
      return pos + len;
    }
    case 9: {
      need(5);
      const childType = buf[pos++];
      const count = buf.readInt32LE(pos);
      pos += 4;
      if (count < 0) throw new Error('Bedrock NBT List 长度为负');
      for (let i = 0; i < count; i++) {
        pos = skipLeNbtPayload(buf, pos, childType, depth + 1);
      }
      return pos;
    }
    case 10: {
      while (true) {
        need(1);
        const childType = buf[pos++];
        if (childType === 0) return pos;
        need(2);
        const nameLen = buf.readUInt16LE(pos);
        pos += 2;
        need(nameLen);
        pos += nameLen;
        pos = skipLeNbtPayload(buf, pos, childType, depth + 1);
      }
    }
    case 11: {
      need(4);
      const count = buf.readInt32LE(pos);
      pos += 4;
      if (count < 0) throw new Error('Bedrock NBT IntArray 长度为负');
      need(count * 4);
      return pos + count * 4;
    }
    case 12: {
      need(4);
      const count = buf.readInt32LE(pos);
      pos += 4;
      if (count < 0) throw new Error('Bedrock NBT LongArray 长度为负');
      need(count * 8);
      return pos + count * 8;
    }
    default:
      throw new Error(`Bedrock 调色板 NBT 未知标签类型：${tagType}`);
  }
}

function sliceNextLeNbtCompound(buf, offset) {
  if (offset + 3 > buf.length) {
    throw new Error(`Bedrock 调色板 NBT 起始截断（offset=${offset}）`);
  }
  if (buf[offset] !== 10) {
    throw new Error(`Bedrock 调色板期望 Compound 标签 (10)，收到 ${buf[offset]}`);
  }
  const nameLen = buf.readUInt16LE(offset + 1);
  const bodyStart = offset + 3 + nameLen;
  if (bodyStart > buf.length) {
    throw new Error('Bedrock 调色板根标签名截断');
  }
  const end = skipLeNbtPayload(buf, bodyStart, 10, 0);
  return { slice: buf.subarray(offset, end), nextOffset: end };
}

function normalizeBedrockStateValue(v) {
  if (v === null || v === undefined) return v;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string') return v;
  if (typeof v.valueOf === 'function') {
    const inner = v.valueOf();
    if (typeof inner === 'bigint') return Number(inner);
    if (typeof inner === 'boolean' || typeof inner === 'number' || typeof inner === 'string') {
      return inner;
    }
  }
  return String(v);
}

function isBedrockAir(name) {
  return (
    !name ||
    name === 'minecraft:air' ||
    name === 'air' ||
    name === 'minecraft:structure_void' ||
    name === 'structure_void'
  );
}

function normalizeBlockId(name) {
  const s = String(name ?? 'minecraft:air');
  return s.includes(':') ? s : `minecraft:${s}`;
}

export function parseSubChunkKey(userKey) {
  if (userKey.length === 10 && userKey[8] === SUBCHUNK_TAG) {
    return {
      chunkX: userKey.readInt32LE(0),
      chunkZ: userKey.readInt32LE(4),
      dimensionId: 0,
      sectionY: userKey.readInt8(9),
    };
  }
  if (userKey.length === 14 && userKey[12] === SUBCHUNK_TAG) {
    return {
      chunkX: userKey.readInt32LE(0),
      chunkZ: userKey.readInt32LE(4),
      dimensionId: userKey.readInt32LE(8),
      sectionY: userKey.readInt8(13),
    };
  }
  return null;
}

/**
 * Decode one Bedrock SubChunk v8 or v9 buffer using workspace nbtify for palette compounds.
 */
export async function decodeBedrockSubChunk(buf, meta, nbtify, limits = DEFAULT_MCWORLD_LIMITS) {
  if (buf.length < 2) {
    throw new Error(`SubChunk (${meta.chunkX},${meta.sectionY},${meta.chunkZ}) 数据截断`);
  }
  const version = buf[0];
  let pos = 1;
  let numLayers = 1;
  let yIndex = meta.sectionY;

  if (version === 9) {
    if (buf.length < 3) {
      throw new Error(`SubChunk v9 (${meta.chunkX},${meta.sectionY},${meta.chunkZ}) 头部截断`);
    }
    numLayers = buf[pos++];
    yIndex = buf.readInt8(pos++);
  } else if (version === 8) {
    numLayers = buf[pos++];
  } else {
    throw new Error(`不支持的 Bedrock SubChunk 格式版本：${version}（支持 v8/v9）`);
  }

  if (numLayers === 0 || numLayers > 4) {
    throw new Error(`无效的 SubChunk 存储层数：${numLayers}`);
  }

  const layers = [];
  for (let layer = 0; layer < numLayers; layer++) {
    if (pos >= buf.length) {
      throw new Error(`SubChunk (${meta.chunkX},${yIndex},${meta.chunkZ}) 层 ${layer} 头部截断`);
    }
    const header = buf[pos++];
    const isRuntime = (header & 1) === 1;
    if (isRuntime) {
      throw new Error('不支持网络运行时 ID 调色板（isRuntime=1）');
    }
    const bitsPerBlock = header >> 1;
    let indices = null;
    let paletteCount = 1;

    if (bitsPerBlock === 0) {
      paletteCount = 1;
    } else {
      if (!VALID_BEDROCK_BITS.has(bitsPerBlock)) {
        throw new Error(`非法的 Bedrock bitsPerBlock：${bitsPerBlock}`);
      }
      const blocksPerWord = Math.floor(32 / bitsPerBlock);
      const wordCount = Math.ceil(4096 / blocksPerWord);
      const wordsBytes = wordCount * 4;
      if (pos + wordsBytes + 4 > buf.length) {
        throw new Error(
          `SubChunk (${meta.chunkX},${yIndex},${meta.chunkZ}) 层 ${layer} 索引数组截断`,
        );
      }
      const mask = (1 << bitsPerBlock) - 1;
      indices = new Uint16Array(4096);
      let cursor = 0;
      for (let w = 0; w < wordCount; w++) {
        const word = buf.readUInt32LE(pos + w * 4);
        for (let slot = 0; slot < blocksPerWord && cursor < 4096; slot++) {
          indices[cursor++] = (word >>> (slot * bitsPerBlock)) & mask;
        }
      }
      pos += wordsBytes;
      paletteCount = buf.readUInt32LE(pos);
      pos += 4;
    }

    if (paletteCount === 0 || paletteCount > limits.maxPaletteEntries) {
      throw new Error(`Bedrock 调色板数量越界：${paletteCount}`);
    }

    const palette = [];
    for (let p = 0; p < paletteCount; p++) {
      const { slice, nextOffset } = sliceNextLeNbtCompound(buf, pos);
      pos = nextOffset;
      const parsed = await nbtify.read(new Uint8Array(slice), {
        endian: 'little',
        compression: null,
        bedrockLevel: false,
        strict: true,
      });
      const data = parsed?.data ?? parsed;
      const rawStates = data?.states && typeof data.states === 'object' ? data.states : {};
      const states = {};
      for (const [k, v] of Object.entries(rawStates)) {
        states[k] = normalizeBedrockStateValue(v);
      }
      palette.push({
        id: normalizeBlockId(data?.name),
        states,
        version: data?.version !== undefined ? normalizeBedrockStateValue(data.version) : null,
      });
    }

    if (indices) {
      for (let i = 0; i < 4096; i++) {
        if (indices[i] >= palette.length) {
          throw new Error(
            `SubChunk (${meta.chunkX},${yIndex},${meta.chunkZ}) 层 ${layer} 调色板索引越界：${indices[i]} >= ${palette.length}`,
          );
        }
      }
    }

    layers.push({ layer, bitsPerBlock, palette, indices });
  }

  return {
    version,
    chunkX: meta.chunkX,
    chunkZ: meta.chunkZ,
    dimensionId: meta.dimensionId,
    sectionY: yIndex,
    layers,
  };
}

/**
 * Decode all Overworld SubChunk records from LevelDB file buffers ({ filename: Buffer }).
 */
export async function decodeBedrockLevelDb(dbBuffers, nbtify, options = {}) {
  const limits = { ...DEFAULT_MCWORLD_LIMITS, ...(options.limits ?? {}) };
  const allRecords = [];
  const tableFiles = [];
  const logFiles = [];
  const warnings = [];

  for (const [name, buf] of Object.entries(dbBuffers)) {
    const base = name.replaceAll('\\', '/').replace(/^db\//, '');
    if (/\.(ldb|sst)$/i.test(base)) {
      tableFiles.push(base);
      for (const record of parseLevelDbTable(buf, limits)) allRecords.push(record);
    } else if (/\.log$/i.test(base)) {
      logFiles.push(base);
      for (const record of parseLevelDbLog(buf)) allRecords.push(record);
    }
  }

  const live = resolveLatestRecords(allRecords);
  // A block entity record is a sequence of little-endian roots (overworld
  // key type 0x31). An empty value is an empty list, not a damaged tag.
  if (options.onBlockEntity) {
    for (const { userKey, value } of live.values()) {
      if (userKey.length !== 9 || userKey[8] !== 0x31) continue;
      let offset = 0;
      while (offset < value.length) {
        const { slice, nextOffset } = sliceNextLeNbtCompound(value, offset);
        const parsed = await nbtify.read(new Uint8Array(slice), {
          endian: 'little',
          compression: null,
          bedrockLevel: false,
          strict: true,
        });
        options.onBlockEntity(parsed?.data ?? parsed);
        offset = nextOffset;
      }
    }
  }
  const subchunks = [];
  const otherDimensions = new Set();
  const chunkSet = new Set();
  const paletteCounts = new Map();
  const blocks = [];
  let nonAirBlocks = 0;
  let extraLayerBlocks = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const subchunkEntries = [];
  for (const rec of live.values()) {
    const meta = parseSubChunkKey(rec.userKey);
    if (!meta) continue;
    if (meta.dimensionId !== 0) {
      otherDimensions.add(meta.dimensionId);
      continue;
    }
    subchunkEntries.push({ meta, value: rec.value });
  }
  if (subchunkEntries.length > limits.maxSubchunks) {
    throw new Error(`Bedrock 子区块数量 ${subchunkEntries.length} 超过预算 ${limits.maxSubchunks}`);
  }

  subchunkEntries.sort(
    (a, b) =>
      a.meta.chunkX - b.meta.chunkX ||
      a.meta.chunkZ - b.meta.chunkZ ||
      a.meta.sectionY - b.meta.sectionY,
  );

  for (const entry of subchunkEntries) {
    const decoded = await decodeBedrockSubChunk(entry.value, entry.meta, nbtify, limits);
    subchunks.push({
      chunkX: decoded.chunkX,
      chunkZ: decoded.chunkZ,
      sectionY: decoded.sectionY,
      version: decoded.version,
      layerCount: decoded.layers.length,
    });
    chunkSet.add(`${decoded.chunkX},${decoded.chunkZ}`);
    for (const l of decoded.layers) {
      if (l.indices === null) {
        const p = l.palette[0];
        if (!isBedrockAir(p.id)) {
          const count = 4096;
          if (l.layer === 0) nonAirBlocks += count;
          else extraLayerBlocks += count;
          paletteCounts.set(p.id, (paletteCounts.get(p.id) ?? 0) + count);
          const x0 = decoded.chunkX * 16;
          const y0 = decoded.sectionY * 16;
          const z0 = decoded.chunkZ * 16;
          minX = Math.min(minX, x0);
          maxX = Math.max(maxX, x0 + 15);
          minY = Math.min(minY, y0);
          maxY = Math.max(maxY, y0 + 15);
          minZ = Math.min(minZ, z0);
          maxZ = Math.max(maxZ, z0 + 15);
          if (options.collectBlocks) {
            for (let x = 0; x < 16; x++) {
              for (let z = 0; z < 16; z++) {
                for (let y = 0; y < 16; y++) {
                  blocks.push({
                    x: x0 + x,
                    y: y0 + y,
                    z: z0 + z,
                    layer: l.layer,
                    id: p.id,
                    states: p.states,
                  });
                }
              }
            }
          }
        }
        continue;
      }

      // Bedrock XZY linear index: x * 256 + z * 16 + y
      for (let i = 0; i < 4096; i++) {
        const p = l.palette[l.indices[i]];
        if (isBedrockAir(p.id)) continue;
        const bx = (i >> 8) & 15;
        const bz = (i >> 4) & 15;
        const by = i & 15;
        const wx = decoded.chunkX * 16 + bx;
        const wy = decoded.sectionY * 16 + by;
        const wz = decoded.chunkZ * 16 + bz;
        if (l.layer === 0) nonAirBlocks += 1;
        else extraLayerBlocks += 1;
        paletteCounts.set(p.id, (paletteCounts.get(p.id) ?? 0) + 1);
        minX = Math.min(minX, wx);
        maxX = Math.max(maxX, wx);
        minY = Math.min(minY, wy);
        maxY = Math.max(maxY, wy);
        minZ = Math.min(minZ, wz);
        maxZ = Math.max(maxZ, wz);
        if (options.collectBlocks) {
          blocks.push({
            x: wx,
            y: wy,
            z: wz,
            layer: l.layer,
            id: p.id,
            states: p.states,
          });
        }
      }
    }
  }

  if (otherDimensions.size > 0) {
    warnings.push(`跳过非主世界维度子区块：${[...otherDimensions].sort().join(', ')}`);
  }

  return {
    tableFiles: tableFiles.sort(),
    logFiles: logFiles.sort(),
    liveRecordCount: live.size,
    chunksDecoded: chunkSet.size,
    subchunksDecoded: subchunks.length,
    nonAirBlocks,
    extraLayerBlocks,
    signedMinY: minY === Infinity ? null : minY,
    bounds: minX === Infinity ? null : { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
    paletteCounts: Object.fromEntries([...paletteCounts.entries()].sort((a, b) => b[1] - a[1])),
    blocks: options.collectBlocks ? blocks : [],
    warnings,
    subchunks,
  };
}
