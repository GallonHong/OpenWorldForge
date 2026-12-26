import schema from '../../../../ml/data/templates/owf-part.schema.json';
import { createSchematic, encodeSchematic } from '../archivox';
import {
  AIR,
  blockIndex,
  blockState,
  checkExchangeSize,
  sizeOf,
  stateParts,
} from '../archivox/exchange-common';
import type { XYZ } from '../voxels';
import {
  MAX_LIBRARY_NAME_CHARS,
  validateFileBytes,
  validateTags,
  type LibraryAddInput,
  type LibraryAssetDetail,
  type LibraryBatchResult,
  type PartSource,
} from './types';

export interface OwfPart extends PartSource {
  size: XYZ;
  palette: { id: string; properties: Record<string, string> }[];
  blocks: [number, number, number, number][];
  styles: string[];
  description: string;
}

function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function strings(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((s) => typeof s === 'string' && s.trim().length > 0);
}

function readState(item: unknown, index: number) {
  if (
    !record(item) ||
    typeof item.id !== 'string' ||
    !item.id.includes(':') ||
    item.id.length > 256 ||
    !record(item.properties) ||
    Object.keys(item).some((key) => key !== 'id' && key !== 'properties') ||
    Object.keys(item.properties).length > 64
  )
    throw new Error(`调色板第 ${index} 项的方块 ID 或属性无效`);
  // The schematic reader accepts text Java states only. Never cast Bedrock states to Java.
  const properties: Record<string, string> = Object.create(null);
  for (const [key, value] of Object.entries(item.properties)) {
    if (typeof value !== 'string' && typeof value !== 'boolean' && !Number.isSafeInteger(value))
      throw new Error(`调色板第 ${index} 项的 ${key} 属性无效`);
    properties[key] = String(value);
  }
  // Round trip to catch injected brackets and commas that would create extra properties.
  const parsed = stateParts(blockState(item.id, properties));
  if (
    parsed.name !== item.id ||
    Object.keys(parsed.properties).length !== Object.keys(properties).length ||
    Object.entries(properties).some(([key, value]) => parsed.properties[key] !== value)
  )
    throw new Error(`调色板第 ${index} 项方块状态包含非法分隔符`);
  if (index === 0 && (item.id !== AIR || Object.keys(properties).length))
    throw new Error('零号状态必须为无属性的 minecraft:air');
  if (
    index &&
    [AIR, 'minecraft:void_air', 'minecraft:cave_air', 'minecraft:structure_void'].includes(item.id)
  )
    throw new Error(`调色板第 ${index} 项不能使用空气或结构空位`);
  return { id: item.id, properties };
}

/** Convert the editable Java subset of v1. No rendered quads, inferred entrance or auto-rotation. */
export function parseOwfPart(value: unknown): OwfPart {
  if (!record(value) || value.schema !== schema.properties.schema.const)
    throw new Error('需要 owf-part-v1 体素数据');
  for (const k of schema.required) if (!Object.hasOwn(value, k)) throw new Error(`缺少 ${k} 字段`);
  for (const k of Object.keys(value))
    if (!Object.hasOwn(schema.properties, k)) throw new Error(`无法保真转换额外字段 ${k}`);
  const {
    id,
    size,
    source_format: sourceFormat,
    front_axis: frontAxis,
    part_role: role,
    bucket,
    quality_score: quality,
    style_tags: styles,
    issues,
    text,
    palette,
    blocks,
  } = value;
  if (
    typeof id !== 'string' ||
    !id.trim() ||
    id !== id.trim() ||
    /[\\/:*?"<>|\x00-\x1f\x7f]/.test(id) ||
    new TextEncoder().encode(id).length > 240 ||
    Array.from(id).length > MAX_LIBRARY_NAME_CHARS
  )
    throw new Error('素材编号无效，不能包含路径、控制符或超长名称');
  if (sourceFormat !== 'litematic' && sourceFormat !== 'schem' && sourceFormat !== 'nbt')
    throw new Error('仅可转换 Java 来源的 OWF 素材，无法确定其他来源的状态和附加层');
  for (const key of [
    'front_axis',
    'part_role',
    'expert',
    'bucket',
    'roof_type',
    'front_facing_visible',
  ] as const) {
    if (!schema.properties[key].enum.includes(value[key] as string))
      throw new Error(`${key} 标注无效`);
  }
  if (
    !strings(issues) ||
    !strings(styles) ||
    !styles.length ||
    new Set(styles).size !== styles.length ||
    typeof quality !== 'number' ||
    !Number.isInteger(quality) ||
    quality < 1 ||
    quality > 5 ||
    !record(text) ||
    typeof text.zh !== 'string' ||
    !text.zh.trim() ||
    typeof text.en_short !== 'string' ||
    !text.en_short.trim() ||
    typeof text.en_detailed !== 'string' ||
    !text.en_detailed.trim()
  )
    throw new Error('素材说明、风格、问题或质量标注无效');
  if (
    !Array.isArray(size) ||
    size.length !== 3 ||
    !size.every((n) => Number.isInteger(n) && n >= 1 && n <= 512)
  )
    throw new Error('尺寸必须为 3 个 1 至 512 的整数');
  const dimensions = sizeOf(size as XYZ);
  const volume = checkExchangeSize(dimensions);
  if (value.core_bounds !== undefined) {
    const bounds = value.core_bounds;
    if (
      !Array.isArray(bounds) ||
      bounds.length !== 2 ||
      !bounds.every((point) => Array.isArray(point) && point.length === 3)
    )
      throw new Error('主体范围需要两个三维坐标');
    const [lo, hi] = bounds as [XYZ, XYZ];
    blockIndex(lo, dimensions);
    blockIndex(hi, dimensions);
    if (lo.some((v, k) => v > hi[k]!)) throw new Error('主体范围起点超过终点');
  }
  if (
    value.overhang !== undefined &&
    (!Array.isArray(value.overhang) ||
      value.overhang.length !== 6 ||
      !value.overhang.every((n) => Number.isSafeInteger(n) && n >= 0))
  )
    throw new Error('外挑距离需要六个非负整数');
  if (!Array.isArray(palette) || palette.length < 2 || palette.length > 8192)
    throw new Error('调色板需要 2 至 8192 个状态');
  const states = palette.map(readState);
  if (!Array.isArray(blocks) || !blocks.length || blocks.length > volume)
    throw new Error('非空气方块列表为空或超过包围盒体积');
  const occupied = new Uint8Array(volume);
  for (const cell of blocks) {
    if (
      !Array.isArray(cell) ||
      cell.length !== 4 ||
      !Number.isInteger(cell[3]) ||
      cell[3] < 1 ||
      cell[3] >= states.length
    )
      throw new Error('方块记录无效或调色板索引越界');
    const index = blockIndex([cell[0], cell[1], cell[2]], dimensions);
    if (occupied[index]) throw new Error(`方块坐标 (${cell.slice(0, 3).join(',')}) 重复`);
    occupied[index] = 1;
  }
  return {
    id,
    size: size as XYZ,
    palette: states,
    blocks,
    sourceFormat,
    frontAxis: frontAxis as PartSource['frontAxis'],
    role: role as string,
    bucket: bucket as string,
    entryPoint: null,
    quality,
    issues,
    styles,
    description: text.zh.trim(),
  };
}

export async function owfPartInput(part: OwfPart): Promise<LibraryAddInput> {
  const { id, size, palette, blocks, styles, description, ...source } = part;
  // Keep in sync with session::editing::asset::decode_java_asset. A library import
  // must not quietly create a part which the current placement tool cannot open.
  if (size[0] * size[1] * size[2] > 65_536)
    throw new Error(`${id}（${size.join('×')}）超过单次放置 65,536 格，未裁剪`);
  const doc = createSchematic(sizeOf(size));
  const states = palette.map((b) => blockState(b.id, b.properties));
  const bytes = await encodeSchematic(
    doc,
    blocks.map(([x, y, z, i]) => ({ x, y, z, state: states[i]! })),
  );
  const title = `${description} · ${id}`;
  return {
    name: `${id}.schem`,
    bytes,
    displayName:
      title.length <= 2 * MAX_LIBRARY_NAME_CHARS &&
      Array.from(title).length <= MAX_LIBRARY_NAME_CHARS
        ? title
        : id,
    tags: validateTags(['owf-part-v1', source.role, source.bucket, ...styles]),
    part: { id, ...source },
  };
}

type Input = File | LibraryAddInput;

async function readText(input: Input) {
  if ('arrayBuffer' in input) validateFileBytes(input.size);
  const bytes = 'arrayBuffer' in input ? await input.arrayBuffer() : input.bytes;
  validateFileBytes(bytes.byteLength);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function parseJson(line: string): OwfPart {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new Error('JSON 格式错误');
  }
  return parseOwfPart(value);
}

export async function readOwfPart(input: Input) {
  const converted = await owfPartInput(parseJson(await readText(input)));
  if ('arrayBuffer' in input) return converted;
  return {
    ...converted,
    displayName: input.displayName ?? converted.displayName,
    tags: validateTags([...(converted.tags ?? []), ...(input.tags ?? [])]),
    favorite: input.favorite,
  };
}

/** One library transaction per item. A bad line or abort leaves already imported versions intact. */
export async function importLibraryBatch(
  inputs: readonly Input[],
  add: (input: Input) => Promise<LibraryAssetDetail>,
  progress?: (count: number) => void,
  signal?: AbortSignal,
): Promise<LibraryBatchResult> {
  const result: LibraryBatchResult = { added: [], failed: [] };
  function fail(name: string, err: unknown) {
    result.failed.push({ name, reason: err instanceof Error ? err.message : String(err) });
  }
  const count = () => result.added.length + result.failed.length;
  for (const input of inputs) {
    if (signal?.aborted) break;
    try {
      if (!/\.jsonl$/i.test(input.name)) {
        result.added.push(await add(input));
      } else {
        const text = await readText(input);
        const ids = new Set<string>();
        let rows = 0;
        let line = 0;
        for (const match of text.matchAll(/[^\n]*\n|[^\n]+$/g)) {
          line++;
          if (signal?.aborted) return result;
          if (!match[0].trim()) continue;
          if (++rows > 2048) throw new Error('单个清单仅处理前 2,048 项，请拆分后再添加剩余部分');
          try {
            const part = parseJson(match[0]);
            if (ids.has(part.id)) throw new Error(`重复编号 ${part.id}`);
            const converted = await owfPartInput(part);
            if (signal?.aborted) return result;
            result.added.push(await add(converted));
            ids.add(part.id);
          } catch (err) {
            fail(`${input.name} · 第 ${line} 行`, err);
          }
          progress?.(count());
        }
        if (!rows) throw new Error('清单中没有素材');
        continue;
      }
    } catch (err) {
      fail(input.name, err);
    }
    progress?.(count());
  }
  return result;
}
