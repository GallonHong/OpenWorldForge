import { Int32, read } from 'nbtify';
import { MUtf8Decoder } from 'mutf-8';
import { java112Release } from './java-legacy';
import { checkJavaCompound, inflateSchematic } from '../archivox/nbt-limits';

// Browser adaptation of tools/arnis/bedrock-db.mjs skipLeNbtPayload.
// Check allocations and duplicate keys before nbtify reads a little-endian compound.
function checkBedrock(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new MUtf8Decoder('mutf-8', { fatal: true });
  let offset = 0,
    entries = 0;
  function take(n: number) {
    if (n < 0 || offset + n > bytes.length) throw new Error('基岩 NBT 长度无效');
    offset += n;
    return offset - n;
  }
  function string() {
    const length = view.getUint16(take(2), true);
    return decoder.decode(bytes.subarray(take(length), offset));
  }
  function payload(type: number, depth: number) {
    if (depth > 64 || ++entries > 250_000) throw new Error('基岩 NBT 结构超限');
    const width = [0, 1, 2, 4, 8, 4, 8][type];
    if (width) {
      take(width);
      return;
    }
    switch (type) {
      case 7:
      case 11:
      case 12: {
        const n = view.getInt32(take(4), true);
        take(n * (type === 7 ? 1 : type === 11 ? 4 : 8));
        break;
      }
      case 8:
        string();
        break;
      case 9: {
        const child = view.getUint8(take(1));
        const length = view.getInt32(take(4), true);
        if (length < 0 || length > 250000 || child > 12) throw new Error('基岩 NBT 列表无效');
        for (let i = 0; i < length; i++) payload(child, depth + 1);
        break;
      }
      case 10: {
        const keys = new Set<string>();
        for (let child = view.getUint8(take(1)); child !== 0; child = view.getUint8(take(1))) {
          const name = string();
          if (name === '__proto__' || keys.has(name)) throw new Error('基岩 NBT 键无效或重复');
          keys.add(name);
          payload(child, depth + 1);
        }
        break;
      }
      default:
        throw new Error('基岩 NBT 标签无效');
    }
  }
  if (view.getUint8(take(1)) !== 10) throw new Error('基岩 NBT 根无效');
  string();
  payload(10, 0);
  if (offset !== bytes.length) throw new Error('基岩 NBT 含尾随数据');
}

export async function readLevel(
  bytes: Uint8Array,
  java: boolean,
  signal: AbortSignal,
  warnings: string[],
) {
  let payload: Uint8Array;
  let storage = 0;
  if (java) {
    payload = bytes[0] === 31 && bytes[1] === 139 ? await inflateSchematic(bytes) : bytes;
    signal.throwIfAborted();
    checkJavaCompound(payload);
  } else {
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length <= 8 || header.getUint32(4, true) !== bytes.length - 8)
      throw new Error('基岩 level.dat 声明长度不符');
    storage = header.getUint32(0, true);
    if (!storage) throw new Error('基岩存储版本无效');
    payload = bytes.subarray(8);
    checkBedrock(payload);
  }
  const root = (
    await read(payload, {
      endian: java ? 'big' : 'little',
      compression: null,
      bedrockLevel: false,
      rootName: true,
    })
  ).data as Record<string, unknown>;
  signal.throwIfAborted();
  const data = (java ? (root.Data ?? root) : root) as Record<string, unknown>;
  const versionName = (data.Version as { Name?: string } | undefined)?.Name;
  const bedrockVersion = data.lastOpenedWithVersion;
  const dataVersion = data.DataVersion instanceof Int32 ? Number(data.DataVersion) : undefined;
  const legacy = java ? java112Release(dataVersion) : undefined;
  const version = java
    ? (legacy ??
      (typeof versionName === 'string' && versionName
        ? versionName
        : Number.isInteger(dataVersion)
          ? 'DataVersion ' + dataVersion
          : '未知 Java 版本'))
    : Array.isArray(bedrockVersion) &&
        bedrockVersion.length >= 3 &&
        bedrockVersion.every((v) => Number.isInteger(Number(v)))
      ? bedrockVersion.slice(0, 3).join('.')
      : 'StorageVersion ' + storage;
  if (legacy) {
    warnings.push('旧版数字 ID 按区块读取。歧义方块和旧方块实体仅供观察，请在「预检边界」中复核。');
    if (versionName && versionName !== legacy)
      warnings.push('世界版本名与 DataVersion 不一致，按区块数据判断');
  }
  if (java && (!dataVersion || dataVersion < 0))
    warnings.push('缺少有效的 Java DataVersion，按各区块自身的版本和格式读取');
  if (!java && data.StorageVersion !== undefined && Number(data.StorageVersion) !== storage)
    throw new Error('基岩存储版本与文件头不一致');
  const spawn: [number, number] = [Number(data.SpawnX), Number(data.SpawnZ)];
  if (!spawn.every((n) => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647)) {
    warnings.push('出生点不可用，初始定位到坐标原点');
    spawn[0] = spawn[1] = 0;
  }
  const name = typeof data.LevelName === 'string' ? data.LevelName.trim().slice(0, 128) : '';
  if (!name && !data.DataVersion && !data.StorageVersion) throw new Error('缺少世界名称和版本信息');
  return {
    version,
    spawn,
    name,
    dataVersion: java && dataVersion !== undefined && dataVersion > 0 ? dataVersion : undefined,
  };
}
