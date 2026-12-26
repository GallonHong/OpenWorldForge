import { invoke } from '@tauri-apps/api/core';
import {
  BlobReader,
  BlobWriter,
  TextReader,
  Uint8ArrayReader,
  ZipWriter,
} from '@zip.js/zip.js/lib/zip-core-native.js';
import { createSchematic, decodeSchematic, encodeSchematic } from '../archivox';
import { blockState, JAVA_1201_DATA_VERSION } from '../archivox/exchange-common';
import { java112World, legacyPlaceholder } from '../world-browser/java-legacy';
import type { Brush, XYZ } from '../voxels';
import type { SelectionSpec } from '../selection-mask';
import { validateEntityNotes, type WorldExtraction } from '../world-browser/extraction';
import { splitChestSlots } from './entity-policy';
import shops from '../../../../contracts/attached-shops.example.json';

export const saveExtraction = (bytes: Uint8Array) => invoke<string>('save_extraction', bytes);

export type Snapshot = WorldExtraction & { focusSlot?: number; blindReference?: boolean };
export type Owner = 0 | 1 | 2 | 3 | 4; // undecided, A, B, shared, excluded
export type Block = {
  x: number;
  y: number;
  z: number;
  state: string;
  at: XYZ;
  index: number;
  palette: number;
};
export type Edit = { min: XYZ; max: XYZ; owner: Owner; indices?: number[] };
export type Split = {
  owners: Owner[];
  distances: [number | null, number | null][];
  edges: [number, number][];
  seeds: [XYZ, XYZ];
};
export const pos = (i: number, size: XYZ, min: XYZ): XYZ => [
  min[0] + (i % size[0]),
  min[1] + Math.floor(i / size[0] / size[2]),
  min[2] + (Math.floor(i / size[0]) % size[2]),
];
export const slot = ([x, y, z]: XYZ, size: XYZ, min: XYZ) =>
  x - min[0] + size[0] * (z - min[2] + size[2] * (y - min[1]));
export const volume = ([x, y, z]: XYZ) => x * y * z;
export const brushState = (b: Brush) =>
  blockState(
    b.id,
    Object.fromEntries(Object.entries(b.properties ?? {}).map(([k, v]) => [k, String(v)])),
  );
export const exampleSeeds = shops.seeds as [XYZ, XYZ];
export function exampleShops(facade = false): Snapshot {
  const min = shops.min as XYZ,
    size = shops.size as XYZ;
  const points = new Set(shops.blocks.map((p) => slot(p as XYZ, size, min)));
  // The constant-material C7 control and its decorated twin have identical
  // occupancy. The separator receives positions only, never this palette.
  const palette: Brush[] = [{ id: 'minecraft:air' }, { id: 'minecraft:stone_bricks' }];
  if (facade)
    palette.push(
      { id: 'minecraft:oak_planks' },
      { id: 'minecraft:glass' },
      { id: 'minecraft:oak_log', properties: { axis: 'y' } },
      { id: 'minecraft:bricks' },
      { id: 'minecraft:white_concrete' },
      { id: 'minecraft:dark_oak_planks' },
    );
  function material(index: number) {
    if (!points.has(index)) return 0;
    if (!facade) return 1;
    const [x, y, z] = pos(index, size, min);
    if (y === 70) return 1;
    if (y >= 74) return y === 74 ? 5 : 7;
    if (z === 4 && (x === -3 || x === 2) && y < 73) return 7;
    if ([-5, -1, 0, 1, 4].includes(x)) return 4;
    if ((z === 0 || z === 4) && y === 72) return 3;
    return y === 73 ? 2 : 6;
  }
  const cells: Snapshot['cells'] = Array.from({ length: volume(size) }, (_, i) => [i, material(i)]);
  return {
    source: {
      sourceId: 'c7',
      displayName: shops.name,
      platform: 'java',
      dimension: 'overworld',
      version: '3465',
      readOnly: true,
    },
    fingerprint: facade ? 'C7-facade-v1' : 'C7-v1',
    min,
    size,
    palette,
    cells,
    holes: [],
    dataVersion: 3465,
  };
}
export async function extractSelection(
  token: number,
  revision: number,
  selection: SelectionSpec,
  name: string,
): Promise<Snapshot> {
  const data = await invoke<
    Omit<Snapshot, 'source' | 'fingerprint'> & { platform: 'java' | 'bedrock' }
  >('extract_building', { token, revision, selection });
  return {
    ...data,
    source: {
      sourceId: 'editor-' + token,
      displayName: name,
      platform: data.platform === 'java' ? 'java' : 'bedrock_dir',
      dimension: 'overworld',
      version: String(data.dataVersion ?? 0),
      readOnly: true,
    },
    fingerprint: 'editor-' + token + '-r' + revision,
  };
}
export function sourceBlocks(src: Snapshot): Block[] {
  const n = volume(src.size);
  if (
    src.size.some((s) => !Number.isInteger(s) || s < 1 || s > 512) ||
    n > 1_000_000 ||
    src.cells.length > 65536 ||
    src.palette[0]?.id !== 'minecraft:air' ||
    src.cells.length + src.holes.length !== n
  )
    throw new Error('选区范围、显式空气或孔洞数量无效');
  const known = new Uint8Array(n);
  for (const i of src.holes) {
    if (!Number.isInteger(i) || i < 0 || i >= n || known[i]) throw new Error('孔洞索引有误');
    known[i] = 1;
  }
  const states = src.palette.map(brushState);
  const out: Block[] = [];
  for (const [index, palette] of src.cells) {
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= n ||
      known[index] ||
      !Number.isInteger(palette) ||
      !states[palette]
    )
      throw new Error('重复的格子或未知方块');
    known[index] = palette ? 2 : 1;
    if (!palette) continue;
    const at = pos(index, src.size, src.min);
    out.push({ at, index, palette, x: at[0], y: at[1], z: at[2], state: states[palette]! });
  }
  if (!out.length) throw new Error('选区中没有可提取的实体方块');
  validateEntityNotes(src, (i) => known[i] === 2);
  if (
    (!src.geometry &&
      (src.nativeProof !== undefined ||
        src.restricted?.length ||
        (src.mode && src.mode !== 'lossless'))) ||
    (src.geometry && !src.mode) ||
    (src.source.platform === 'java' &&
      ((src.mode && src.mode !== 'lossless') || src.nativeProof !== undefined))
  )
    throw Error('提取模式与使用场景不匹配');
  if (
    src.entities?.some(([index]) => known[index] !== 2) ||
    new Map(src.entities).size !== (src.entities?.length ?? 0)
  )
    throw new Error('方块实体不在有效的格子内');
  return out;
}
export async function splitBuildings(blocks: Block[], seeds: [XYZ, XYZ]): Promise<Split> {
  const p = await invoke<Omit<Split, 'seeds'>>('separate_buildings', {
    points: blocks.map((b) => b.at),
    seeds,
  });
  if (
    p.owners.length !== blocks.length ||
    p.distances.length !== blocks.length ||
    p.owners.some((o) => ![0, 1, 2].includes(o))
  )
    throw new Error('分栋结果不完整');
  return { ...p, seeds };
}
export function review(blocks: Block[], proposal: Split | undefined, changes: Edit[]) {
  const masks = changes.map((e) => (e.indices ? new Set(e.indices) : null));
  const owners = blocks.map(({ at, index }, i) => {
    for (let j = changes.length - 1; j >= 0; j--) {
      const e = changes[j]!;
      if (masks[j] ? masks[j]!.has(index) : at.every((v, k) => v >= e.min[k]! && v <= e.max[k]!))
        return e.owner;
    }
    return proposal?.owners[i] ?? 1;
  });
  const groups = [1, 2].map((side) => blocks.filter((_, i) => owners[i]! & side)) as [
    Block[],
    Block[],
  ];
  const shared = owners.filter((x) => x === 3).length,
    undecided = owners.filter((x) => x === 0).length,
    excluded = owners.filter((x) => x === 4).length;
  return {
    owners,
    groups,
    shared,
    undecided,
    excluded,
    union: groups[0].length + groups[1].length - shared,
  };
}

export function bounds(blocks: Block[]) {
  const min: XYZ = [Infinity, Infinity, Infinity],
    max: XYZ = [-Infinity, -Infinity, -Infinity];
  for (const { at } of blocks)
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a]!, at[a]!);
      max[a] = Math.max(max[a]!, at[a]!);
    }
  return { min, max, size: max.map((n, k) => n - min[k]! + 1) as XYZ };
}
// A trimmed copy is translated only. Retain world coordinates for reassembly and
// retain every omitted cell as a real hole, including the other shop's interior.
export function crop(src: Snapshot, group: Block[], includeAir: boolean, trim: boolean) {
  if (!group.length) throw new Error('没有选择可导出的方块');
  const { min, size } = trim ? bounds(group) : src;
  const n = volume(size);
  const cells: Snapshot['cells'] = [],
    holes: number[] = [],
    entities: NonNullable<Snapshot['entities']> = [];
  const payloads = new Map(src.entities);
  const localBySlot = new Map<number, number>();
  const keep = new Set(group.map((b) => b.index));
  const [missing] = splitChestSlots(src, keep);
  if (missing) throw Error(missing[1]);
  const covered = new Uint8Array(n);
  for (const [i, p] of src.cells) {
    if (p === 0 ? !includeAir : !keep.has(i)) continue;
    const at = pos(i, src.size, src.min);
    if (at.some((v, k) => v < min[k]! || v >= min[k]! + size[k]!)) continue;
    const local = slot(at, size, min);
    cells.push([local, p]);
    if (p) localBySlot.set(i, local);
    covered[local] = 1;
    const entity = payloads.get(i);
    if (entity !== undefined) entities.push([local, entity]);
  }
  for (let i = 0; i < n; i++) if (!covered[i]) holes.push(i);
  function remap<T>(rows?: [number, T][]): [number, T][] {
    const result: [number, T][] = [];
    for (const [i, value] of rows ?? []) {
      const local = localBySlot.get(i);
      if (local !== undefined) result.push([local, value]);
    }
    return result;
  }
  return {
    min,
    size,
    cells,
    holes,
    palette: src.palette,
    entities,
    mode: src.mode,
    ...(src.nativeProof !== undefined ? { nativeProof: src.nativeProof } : {}),
    restricted: remap(src.restricted),
    stripped: remap(src.stripped),
    entityTypes: remap(src.entityTypes),
    entityVersions: remap(src.entityVersions),
  };
}
export type Slice = ReturnType<typeof crop>;
export function anchorShift(part: Slice, anchor: XYZ) {
  const local = anchor.map((v, k) => v - part.min[k]!) as XYZ;
  if (local.some((v, k) => !Number.isInteger(v) || v < 0 || v >= part.size[k]!))
    throw new Error('锚点须位于裁剪后的范围内');
  if (!part.cells.some(([i, p]) => p && i === slot(anchor, part.size, part.min)))
    throw new Error('请将锚点放在副本的实际方块上');
  return { world: anchor, local, toLocal: part.min.map((n) => -n), toWorld: part.min };
}
export async function encodePart(src: Snapshot, part: Slice) {
  const { size, min, cells, holes, palette, entities } = part;
  if (src.mode !== part.mode || src.nativeProof !== part.nativeProof || part.restricted.length)
    throw new Error('包含受阻方块或提取模式已改变，无法输出');
  if (src.source.platform !== 'java') {
    if (!src.mode && entities.length) throw Error('缺少基岩实体迁移信息，请重新提取');
    const bytes = new Uint8Array(
      await invoke<ArrayBuffer>('bedrock_building_copy', {
        copy: src.mode ? part : { min, size, cells, holes, palette },
      }),
    );
    return { ext: '.mcstructure', bytes };
  }
  // Region extraction already resolved numeric IDs in Rust. Never label the
  // resulting namespaced states as pre-flattening data, or mutate the source.
  // Editor selections (e.g. an existing .schem) keep their own format version.
  const legacyWorld = java112World(src);
  if (legacyWorld && entities.length) throw Error('旧版方块实体仅供观察，请先复核选区');
  if (cells.some(([, p]) => p !== 0 && legacyPlaceholder.test(palette[p]!.id)))
    throw Error('存在无法识别的旧版方块，不能保存副本');
  const byIndex = new Map(entities);
  const states = palette.map(brushState);
  const blocks = cells
    .filter(([, p]) => p !== 0)
    .map(([i, p]) => {
      const [x, y, z] = pos(i, size, [0, 0, 0]);
      const raw = byIndex.get(i);
      return {
        x,
        y,
        z,
        state: states[p]!,
        entity: raw ? Uint8Array.from(atob(raw), (v) => v.charCodeAt(0)) : undefined,
      };
    });
  for (const i of holes) {
    const [x, y, z] = pos(i, size, [0, 0, 0]);
    blocks.push({ x, y, z, state: 'minecraft:structure_void', entity: undefined });
  }
  const dataVersion = legacyWorld
    ? JAVA_1201_DATA_VERSION
    : src.dataVersion && src.dataVersion > 0
      ? src.dataVersion
      : 0;
  const bytes = await encodeSchematic(
    {
      ...createSchematic({ width: size[0], height: size[1], length: size[2] }, dataVersion),
      offset: min,
    },
    blocks,
  );
  const check = await decodeSchematic(bytes);
  if (
    check.dataVersion !== dataVersion ||
    check.blocks.length !== blocks.length ||
    check.offset.some((v, k) => v !== min[k])
  )
    throw new Error('副本回读版本、数量或偏移不一致');
  const expected = new Map(blocks.map((b) => [b.x + size[0] * (b.z + size[2] * b.y), b]));
  for (const b of check.blocks) {
    const key = b.x + size[0] * (b.z + size[2] * b.y);
    const before = expected.get(key);
    if (!before || before.state !== b.state || !!before.entity !== !!b.entity)
      throw new Error('副本回读状态或实体不一致');
    expected.delete(key);
  }
  return { ext: '.schem', bytes };
}

export type Item = { path: string; body: string | Blob | Uint8Array };
export async function archive(items: Item[], signal?: AbortSignal) {
  const zip = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });
  const used = new Set<string>();
  for (const { path, body } of items) {
    signal?.throwIfAborted();
    if (
      !/^[a-z0-9_./-]+$/i.test(path) ||
      path.startsWith('/') ||
      path.includes('..') ||
      used.has(path)
    )
      throw new Error('不安全或重复的清单路径');
    used.add(path);
    await zip.add(
      path,
      typeof body === 'string'
        ? new TextReader(body)
        : body instanceof Blob
          ? new BlobReader(body)
          : new Uint8ArrayReader(body),
      { signal },
    );
  }
  return zip.close();
}
