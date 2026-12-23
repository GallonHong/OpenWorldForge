// Zero-dependency cross-runtime PNG codec (Browser + Node 24) for embedded GLB textures.
// Supports 8-bit grayscale (0), RGB (2), indexed PLTE+tRNS (3), gray+alpha (4), RGBA (6).
// Enforces byte and pixel budgets BEFORE inflating IDAT to prevent decompression bombs.
import type { Rgba } from './types';

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface DecodedPngImage {
  readonly width: number;
  readonly height: number;
  /** Row-major top-to-bottom RGBA bytes (length = width * height * 4). */
  readonly rgba: Uint8Array;
}

export interface PngDecodeLimits {
  readonly maxBytes: number;
  readonly maxPixels: number;
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

function writeU32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function chunkType(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset]!,
    bytes[offset + 1]!,
    bytes[offset + 2]!,
    bytes[offset + 3]!,
  );
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c ^= bytes[i]!;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

async function deflateZlib(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  const writePromise = writer.write(copy).then(() => writer.close());
  const buf = await new Response(cs.readable).arrayBuffer();
  await writePromise;
  return new Uint8Array(buf);
}

async function inflateZlibBounded(data: Uint8Array, maxOutputBytes: number): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(copy).then(() => writer.close());
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxOutputBytes) {
        await reader.cancel();
        throw new Error(`PNG 解压后数据 ${total} 字节超过预算 ${maxOutputBytes} 字节`);
      }
      chunks.push(value);
    }
  } finally {
    await writePromise.catch(() => undefined);
  }
  return concatBytes(chunks);
}

/**
 * Decode an embedded PNG image into RGBA bytes while enforcing strict byte & pixel budgets.
 */
export async function decodePngRgba(
  bytes: Uint8Array,
  limits: PngDecodeLimits,
): Promise<DecodedPngImage> {
  if (bytes.byteLength === 0 || bytes.byteLength > limits.maxBytes) {
    throw new Error(
      `内嵌贴图大小无效（须在 1..${limits.maxBytes} 字节之间，实际 ${bytes.byteLength}）`,
    );
  }
  if (bytes.byteLength < 8 + 25) {
    throw new Error('PNG 文件截断（不足头部最小长度）');
  }
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIG[i]) {
      throw new Error('不是有效的 PNG 贴图（签名不匹配）');
    }
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let sawIhdr = false;
  let sawIend = false;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatParts: Uint8Array[] = [];

  let pos = 8;
  while (pos < bytes.byteLength) {
    if (pos + 8 > bytes.byteLength) {
      throw new Error('PNG chunk 头部截断');
    }
    const len = readU32BE(bytes, pos);
    const type = chunkType(bytes, pos + 4);
    pos += 8;
    if (pos + len + 4 > bytes.byteLength) {
      throw new Error(`PNG chunk ${type} 内容截断`);
    }
    const data = bytes.subarray(pos, pos + len);
    pos += len + 4; // skip CRC

    if (type === 'IHDR') {
      if (len !== 13 || sawIhdr) throw new Error('PNG IHDR 无效或重复');
      width = readU32BE(data, 0);
      height = readU32BE(data, 4);
      bitDepth = data[8]!;
      colorType = data[9]!;
      const compression = data[10]!;
      const filter = data[11]!;
      interlace = data[12]!;
      if (width === 0 || height === 0) throw new Error('PNG 贴图尺寸不能为 0');
      const pixels = width * height;
      if (!Number.isSafeInteger(pixels) || pixels > limits.maxPixels) {
        throw new Error(`内嵌贴图像素 ${width}×${height} 超过预算 ${limits.maxPixels} 像素`);
      }
      if (compression !== 0 || filter !== 0) {
        throw new Error(`不支持的 PNG 压缩/滤波方法：${compression}/${filter}`);
      }
      if (interlace !== 0) {
        throw new Error('暂不支持交错式 (Adam7) PNG 贴图');
      }
      if (bitDepth !== 8) {
        throw new Error(`暂不支持 ${bitDepth} 位深 PNG 贴图（仅支持 8-bit）`);
      }
      if (![0, 2, 3, 4, 6].includes(colorType)) {
        throw new Error(`不支持的 PNG 颜色类型：${colorType}`);
      }
      sawIhdr = true;
    } else if (type === 'PLTE') {
      if (len % 3 !== 0) throw new Error('PNG PLTE 长度不是 3 的倍数');
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }
  }

  if (!sawIhdr || !sawIend || idatParts.length === 0) {
    throw new Error('PNG 文件结构不完整（缺少 IHDR、IDAT 或 IEND）');
  }

  const bpp =
    colorType === 6 ? 4 : colorType === 4 ? 2 : colorType === 2 ? 3 : colorType === 3 ? 1 : 1;
  const rowBytes = width * bpp;
  const expectedLen = height * (1 + rowBytes);
  const inflated = await inflateZlibBounded(concatBytes(idatParts), expectedLen);
  if (inflated.byteLength !== expectedLen) {
    throw new Error(`PNG 解压长度不匹配（预期 ${expectedLen}，实际 ${inflated.byteLength}）`);
  }

  const recon = new Uint8Array(height * rowBytes);
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (1 + rowBytes)]!;
    const srcRow = y * (1 + rowBytes) + 1;
    const dstRow = y * rowBytes;
    const prevRow = (y - 1) * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const raw = inflated[srcRow + x]!;
      const left = x >= bpp ? recon[dstRow + x - bpp]! : 0;
      const up = y > 0 ? recon[prevRow + x]! : 0;
      const upLeft = y > 0 && x >= bpp ? recon[prevRow + x - bpp]! : 0;
      let val: number;
      switch (filter) {
        case 0:
          val = raw;
          break;
        case 1:
          val = raw + left;
          break;
        case 2:
          val = raw + up;
          break;
        case 3:
          val = raw + ((left + up) >> 1);
          break;
        case 4:
          val = raw + paethPredictor(left, up, upLeft);
          break;
        default:
          throw new Error(`PNG 第 ${y} 行滤波类型非法：${filter}`);
      }
      recon[dstRow + x] = val & 0xff;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  const totalPixels = width * height;
  for (let i = 0; i < totalPixels; i++) {
    const out = i * 4;
    if (colorType === 6) {
      rgba[out] = recon[out]!;
      rgba[out + 1] = recon[out + 1]!;
      rgba[out + 2] = recon[out + 2]!;
      rgba[out + 3] = recon[out + 3]!;
    } else if (colorType === 2) {
      const p = i * 3;
      rgba[out] = recon[p]!;
      rgba[out + 1] = recon[p + 1]!;
      rgba[out + 2] = recon[p + 2]!;
      rgba[out + 3] = 255;
    } else if (colorType === 4) {
      const p = i * 2;
      const g = recon[p]!;
      rgba[out] = g;
      rgba[out + 1] = g;
      rgba[out + 2] = g;
      rgba[out + 3] = recon[p + 1]!;
    } else if (colorType === 0) {
      const g = recon[i]!;
      rgba[out] = g;
      rgba[out + 1] = g;
      rgba[out + 2] = g;
      rgba[out + 3] = 255;
    } else {
      if (!palette) throw new Error('PNG 索引色贴图缺少 PLTE 调色板');
      const idx = recon[i]!;
      const p = idx * 3;
      rgba[out] = palette[p] ?? 0;
      rgba[out + 1] = palette[p + 1] ?? 0;
      rgba[out + 2] = palette[p + 2] ?? 0;
      rgba[out + 3] = trns && idx < trns.byteLength ? trns[idx]! : 255;
    }
  }

  return { width, height, rgba };
}

/**
 * Sample an RGBA pixel at glTF UV coordinates (top-left origin, repeat wrap).
 */
export function sampleTextureRgba(image: DecodedPngImage, u: number, v: number): Rgba {
  const wrap = (val: number) => {
    const f = val - Math.floor(val);
    return f >= 1 ? 0 : f < 0 ? f + 1 : f;
  };
  const px = Math.min(image.width - 1, Math.floor(wrap(u) * image.width));
  const py = Math.min(image.height - 1, Math.floor(wrap(v) * image.height));
  const off = (py * image.width + px) * 4;
  return [
    image.rgba[off]! / 255,
    image.rgba[off + 1]! / 255,
    image.rgba[off + 2]! / 255,
    image.rgba[off + 3]! / 255,
  ];
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  writeU32BE(out, 0, data.byteLength);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  writeU32BE(out, 8 + data.byteLength, crc32(out, 4, 8 + data.byteLength));
  return out;
}

/**
 * Encode an 8-bit RGBA image to PNG bytes (used for deterministic synthetic fixtures & tests).
 */
export async function encodePngRgba(
  width: number,
  height: number,
  rgba: Uint8Array,
): Promise<Uint8Array> {
  if (rgba.byteLength !== width * height * 4) {
    throw new Error('RGBA 缓冲长度与尺寸不匹配');
  }
  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 8; // bitDepth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowBytes = width * 4;
  const raw = new Uint8Array(height * (1 + rowBytes));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + rowBytes)] = 0; // None filter
    raw.set(rgba.subarray(y * rowBytes, (y + 1) * rowBytes), y * (1 + rowBytes) + 1);
  }
  const compressed = await deflateZlib(raw);
  return concatBytes([
    PNG_SIG,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', new Uint8Array(0)),
  ]);
}
