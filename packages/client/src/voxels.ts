import type { AssetMeta, PlacementStats } from './assets';
import { validGroups, type EditGroup, type GroupAction } from './groups';
import type { MaterialSelectionRecord } from './block-catalog';
import { isMaterial } from './materials';
import { validateProjectCreate, type ProjectCreateIntent } from './project-templates';
export type { ProjectCreateIntent } from './project-templates';
import { validGraphSettings } from './district-graph/runtime';
import { validDistrict, type DistrictReport, type DistrictRequest } from './district';
import { validRoad, type RoadSpec, type RoadReport } from './road-profile';
import type { BlueprintInfo } from './blueprints';
import { isValidTerrainDocument, type TerrainAction, type TerrainDocument } from './terrain';
import { invoke, isTauri } from '@tauri-apps/api/core';
import fixture from '../../../contracts/voxel.example.json';

export type XYZ = [number, number, number];
export type Quad = [number, number, number, number, number, number, number];
export interface LinkedPart {
  id: string;
  name: string;
  role: import('./asset-editor/types').PartRole;
  bounds: [XYZ, XYZ];
  locked: boolean;
}
export interface LinkedSource {
  asset_id: number;
  asset_version: number;
  library_id: string;
  version: number;
  name: string;
}
export interface LinkedInfo {
  id: number;
  library_id: string;
  version: number;
  name: string;
  target: XYZ;
  anchor: XYZ;
  orientation: Orientation;
  bounds: [XYZ, XYZ];
  parts: LinkedPart[];
}
export type InstanceOp =
  | ({ kind: 'place'; target: XYZ; anchor: XYZ; orientation: Orientation } & LinkedSource)
  | ({ kind: 'upgrade'; id: number; previous: number } & Omit<LinkedSource, 'name'>)
  | { kind: 'mark'; id: number; part: LinkedPart }
  | { kind: 'lock'; id: number; part_id: string; locked: boolean }
  | { kind: 'move'; id: number; previous: number; target: XYZ; keep_manual: boolean }
  | { kind: 'detach'; id: number };
export async function openEditorWindow(request: {
  token?: number;
  windowKey?: [number, number];
  center: [number, number];
  source: WorldProjectStatus['source'];
  resume: boolean;
}) {
  return parsePreview(await invoke('edit_world_window', request));
}
export type EditStatus = {
  worldProject?: WorldProjectStatus;
  groups?: EditGroup[];
  activeGroup?: number;
  project?: ProjectCreateIntent;
  built?: number;
  graphSettings?: import('./district-graph').DistrictSettings;
  hotbar?: (MaterialSelectionRecord | null)[];
  district?: DistrictReport;
  road?: RoadReport;
  instances?: LinkedInfo[];
  instance_preview?: {
    instance_id: number;
    previous: number;
    version: number;
    changed: number;
    preserved: XYZ[];
  };
  clipboard?: XYZ;
  clipboard_cells?: number;
  destination?: [XYZ, XYZ];
  warning?: string;
  terrainConflict?: true;
  placement?: PlacementStats;
  assets?: AssetMeta[];
  protected: [XYZ, XYZ] | null;
  terrain?: TerrainDocument;
  token: number;
  revision: number;
  cursor?: number;
  undo: boolean;
  redo: boolean;
  pending: number;
  dirty: boolean;
};
export type Brush = { id: string; properties?: Record<string, string | number | boolean> };
export type Selection = { min: XYZ; max: XYZ };
export type Orientation = {
  rotation: 0 | 90 | 180 | 270;
  mirror: 'none' | 'x' | 'z';
  include_air: boolean;
};
type Source = Selection & { selection?: import('./selection-mask').SelectionSpec };
export type SelectionTool =
  | { mode: 'paste'; target: XYZ; orientation: Orientation; empty: boolean }
  | { mode: 'move'; source: Source; delta: XYZ; orientation: Orientation }
  | {
      mode: 'array';
      source: Selection;
      step: XYZ;
      copies: number;
      include_air: boolean;
      empty: boolean;
    }
  | {
      mode: 'flood';
      source: Selection;
      seed: XYZ;
      brush: Brush;
      diagonal: boolean;
      strict: boolean;
    }
  | {
      mode: 'place';
      asset_id: number;
      asset_version: number;
      target: XYZ;
      anchor: XYZ;
      orientation: Orientation;
      empty: boolean;
      allow_partial?: boolean;
    };
type PaintStroke = Selection & {
  brush: Brush;
  filter?: Brush;
  empty_only?: boolean;
  pattern?: 'fill' | 'walls' | 'shell' | 'outline' | 'line';
};
export type EditAction =
  | GroupAction
  | import('./placement-review').PlacementPreviewAction
  | import('./district-graph').DistrictGraphPreviewAction
  | {
      action: 'build';
      stroke: {
        mode: 'place' | 'erase';
        axis: 0 | 1 | 2;
        samples: XYZ[];
        material?: MaterialSelectionRecord;
        revision: number;
      };
    }
  | { action: 'hotbar'; index: number; record: MaterialSelectionRecord | null }
  | { action: 'repair'; stroke: PaintStroke }
  | { action: 'masked'; stroke: PaintStroke; selection: import('./selection-mask').SelectionSpec }
  | { action: 'district'; op: DistrictRequest }
  | { action: 'road'; op: RoadSpec }
  | { action: 'cableRepair'; line: [XYZ, XYZ] }
  | { action: 'copy'; source: Source }
  | { action: 'tool'; tool: SelectionTool }
  | ({ action: 'protect' } & Selection)
  | { action: 'unlock' }
  | {
      action: 'preview';
      stroke: PaintStroke;
    }
  | { action: 'instance'; op: InstanceOp }
  | { action: 'terrain'; op: TerrainAction }
  | { action: 'commit' | 'cancel' | 'undo' | 'redo' }
  | { action: 'slice'; low: number; high: number };
export async function editWorld(
  token: number,
  action: EditAction,
  material?: MaterialSelectionRecord,
  firstWrite?: import('./project-drafts').FirstWrite,
) {
  const scope = action.action === 'group' ? action.scope : undefined;
  const first = await firstWrite?.();
  const draft = first ? { key: first.key, name: first.name } : undefined;
  const result = await invoke('voxel_edit', { token, action, material, scope, draft });
  if (
    first &&
    result &&
    typeof result === 'object' &&
    'firstDraft' in result &&
    'preview' in result
  ) {
    const preview = parsePreview(result.preview);
    if (preview.edit?.revision !== 1) throw Error('首次修改回执与工作副本不符');
    first.accept(result.firstDraft as import('./project-drafts').DraftEntry);
    return preview;
  }
  return parsePreview(result);
}
export async function createProject(intent: ProjectCreateIntent, token?: number, folder?: string) {
  const v = parsePreview(await invoke('create_project', { intent, token, folder }));
  if (!v.edit?.project) throw Error('未收到新工程范围');
  return v;
}
export function workplaneFor(
  data: { edit?: Pick<EditStatus, 'project'> } | undefined,
  slice?: Slice,
) {
  const p = data?.edit?.project;
  if (!p || (slice && (p.planeY < slice[0] || p.planeY > slice[1]))) return;
  const min: XYZ = [...p.origin];
  const max = min.map((v, i) => v + p.size[i]! - 1) as XYZ;
  return { min, max, planeY: p.planeY };
}
export const exportStructure = (token: number) =>
  invoke<[string, number]>('export_structure', { token });
export const saveCopy = (token: number, folder?: string, name?: string) =>
  invoke<string>('save_copy', { token, folder, name });
export type VoxelPreview = {
  /** Lowest open-air Y by x + z * 48, relative to the active 3×3 window. */
  skyline?: number[];
  edit?: EditStatus;
  version: 1;
  source:
    | 'demo'
    | 'java'
    | 'bedrock'
    | 'schem'
    | 'litematic'
    | 'nbt'
    | 'project_java'
    | 'project_bedrock';
  min: XYZ;
  max: XYZ;
  chunks: number;
  secondary: number;
  palette: (Brush & {
    count: number;
    properties: Record<string, string | number | boolean>;
    layer?: 'blend' | 'cutout';
  })[];
  pages: { at: XYZ; quads: Quad[]; parts?: [number, number, number, number][] }[];
};
export type Region = { file: File; slots: number[]; loc: DataView; base: [number, number] };
export type VoxelInput = {
  /** Present only when explicitly reopening this local working draft. */
  draftKey?: string;
  draftStamp?: number;
  projectName?: string;
  projectFolder?: string;
  blueprint?: BlueprintInfo;
  name: string;
  bytes: Uint8Array;
  region?: Region;
  slot?: number;
};
export interface WorldProjectStatus {
  source: { sourceId: string; name: string; dataVersion: number; bedrock: boolean };
  center: [number, number];
  height: [number, number];
  backups: [number, number][];
  changed: [XYZ, string][];
  overrides: [XYZ, number][];
  palette: Brush[];
}
export type Slice = [number, number];
const limit = 16 * 1024 * 1024;

export function chunkCoords(region: Region, slot: number) {
  return [region.base[0] + (slot % 32), region.base[1] + Math.floor(slot / 32)].join(', ');
}
export async function regionInput(region: Region, slot: number): Promise<VoxelInput> {
  const { file, slots, loc } = region;
  if (!slots.includes(slot)) throw new Error('该区块没有数据');
  const neighbors = slots.filter(
    (i) => Math.abs((i % 32) - (slot % 32)) <= 1 && Math.abs((i >> 5) - (slot >> 5)) <= 1,
  );
  const chunks = await Promise.all(
    neighbors.map(async (i) => {
      const item = loc.getUint32(4 * i);
      const offset = (item >>> 8) * 4096;
      const size = (item & 255) * 4096;
      if (offset < 8192 || !size || offset + size > file.size) throw new Error('区域扇区位置无效');
      const raw = await file.slice(offset, offset + size).arrayBuffer();
      const length = new DataView(raw).getUint32(0);
      if (length < 2 || length + 4 > raw.byteLength) throw new Error('区块长度错误或使用外部区块');
      return new Uint8Array(raw, 0, length + 4);
    }),
  );
  const bytes = new Uint8Array(chunks.reduce((s, v) => s + v.length, 0));
  let p = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, p);
    p += chunk.length;
  }
  return { name: file.name, bytes, region, slot };
}

export async function fileInput(file: File): Promise<VoxelInput> {
  if (/\.(schem|litematic|nbt)$/i.test(file.name)) {
    if (!file.size || file.size > limit) throw new Error('蓝图须在 16 MiB 以内');
    const { schematicInput } = await import('./blueprints');
    return schematicInput(file.name, new Uint8Array(await file.arrayBuffer()));
  }
  if (/\.owfedit$/i.test(file.name)) {
    const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const worldArchive = new TextDecoder().decode(head.subarray(8, 12)) === 'OWM1';
    if (file.size > (worldArchive ? 66 : 18) * 1024 * 1024 + 8 || file.size < 10)
      throw new Error('工程副本大小无效');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (new TextDecoder().decode(bytes.subarray(0, 4)) !== 'OWE1')
      throw new Error('无法识别工程副本');
    if (
      (bytes[8] === 31 && bytes[9] === 139) ||
      new TextDecoder().decode(bytes.subarray(8, 12)) === 'OWJ1'
    )
      return (await import('./blueprints')).schematicInput(file.name, bytes);
    return { name: file.name, bytes };
  }
  if (/\.mcstructure$/i.test(file.name)) {
    if (file.size < 4 || file.size > limit) throw new Error('结构文件须为 4 字节至 16 MiB');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes[0] !== 10) throw new Error('不是有效的基岩版结构文件');
    return { name: file.name, bytes };
  }
  if (!/\.mca$/i.test(file.name) || file.size < 8192)
    throw new Error('请选择 .mca、.mcstructure、.schem、.nbt、.litematic 或 .owfedit 文件');
  const loc = new DataView(await file.slice(0, 4096).arrayBuffer());
  const slots = Array.from({ length: 1024 }, (_, i) => i).filter((i) => loc.getUint32(i * 4) !== 0);
  if (!slots.length) throw new Error('该区域没有区块');
  const center = (i: number) => ((i % 32) - 16) ** 2 + ((i >> 5) - 16) ** 2;
  const slot = slots.reduce((a, b) => (center(a) < center(b) ? a : b));
  const name = /^r\.(-?\d+)\.(-?\d+)\.mca$/i.exec(file.name);
  return regionInput(
    { file, loc, slots, base: [Number(name?.[1] ?? 0) * 32, Number(name?.[2] ?? 0) * 32] },
    slot,
  );
}

export function parsePreview(raw: unknown): VoxelPreview {
  const fail = () => {
    throw new Error('体素预览响应无效');
  };
  const v = raw as VoxelPreview;
  const xyz = (a: unknown) =>
    Array.isArray(a) &&
    a.length === 3 &&
    a.every((n) => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647);
  const status = v?.edit;
  const stream = status?.worldProject;
  if (stream !== undefined) {
    const chunk = (p: unknown) =>
      Array.isArray(p) &&
      p.length === 2 &&
      p.every((x) => Number.isInteger(x) && Math.abs(x) <= 1875000);
    if (
      !stream ||
      !stream.source ||
      !/^[a-f0-9]{64}$/i.test(stream.source.sourceId) ||
      typeof stream.source.name !== 'string' ||
      !Number.isInteger(stream.source.dataVersion) ||
      typeof stream.source.bedrock !== 'boolean' ||
      stream.source.bedrock !== (v.source === 'bedrock') ||
      !Array.isArray(stream.height) ||
      stream.height.length !== 2 ||
      !stream.height.every(Number.isInteger) ||
      stream.height[0] > stream.height[1] ||
      !Array.isArray(v.skyline) ||
      v.skyline.length !== 2304 ||
      !v.skyline.every(Number.isInteger) ||
      !chunk(stream.center) ||
      !Array.isArray(stream.backups) ||
      !stream.backups.every(chunk) ||
      !Array.isArray(stream.changed) ||
      stream.changed.some((p) => !Array.isArray(p) || !xyz(p[0]) || typeof p[1] !== 'string') ||
      !Array.isArray(stream.palette) ||
      !stream.palette.every((b) => b && typeof b.id === 'string') ||
      !Array.isArray(stream.overrides) ||
      stream.overrides.length !== stream.changed.length ||
      stream.overrides.some(([at, id]) => !xyz(at) || !Number.isInteger(id) || !stream.palette[id])
    )
      fail();
  }
  const p = status?.project;
  if (p !== undefined) {
    if (
      !p ||
      typeof p.displayName !== 'string' ||
      !xyz(p.origin) ||
      !xyz(p.size) ||
      v.source !== 'project_' + p.platform ||
      !validateProjectCreate(p).ok
    )
      fail();
  } else if (v?.source === 'project_java' || v?.source === 'project_bedrock') fail();
  if (
    status !== undefined &&
    (!status ||
      !validGroups(status.groups, status.activeGroup) ||
      (status.graphSettings !== undefined && !validGraphSettings(status.graphSettings)) ||
      (status.built !== undefined &&
        (!Number.isSafeInteger(status.built) || status.built < 1 || status.built > 65536)) ||
      (status.district !== undefined && !validDistrict(status.district)) ||
      (status.road !== undefined && !validRoad(status.road)) ||
      (status.instances !== undefined &&
        (!Array.isArray(status.instances) ||
          status.instances.some(
            (i) =>
              !i ||
              !Number.isSafeInteger(i.id) ||
              !Number.isSafeInteger(i.version) ||
              typeof i.library_id !== 'string' ||
              typeof i.name !== 'string' ||
              !Array.isArray(i.bounds) ||
              i.bounds.length !== 2 ||
              !i.bounds.every(xyz) ||
              !Array.isArray(i.parts) ||
              i.parts.some(
                (p) =>
                  !p ||
                  typeof p.id !== 'string' ||
                  typeof p.name !== 'string' ||
                  !Array.isArray(p.bounds) ||
                  p.bounds.length !== 2 ||
                  !p.bounds.every(xyz),
              ),
          ))) ||
      (status.instance_preview !== undefined &&
        (!status.pending ||
          !status.instance_preview ||
          !Array.isArray(status.instance_preview.preserved) ||
          !status.instance_preview.preserved.every(xyz))) ||
      (status.hotbar !== undefined &&
        (!Array.isArray(status.hotbar) ||
          status.hotbar.length !== 9 ||
          status.hotbar.some((m) => m !== null && !isMaterial(m)))) ||
      (status.clipboard !== undefined &&
        (!xyz(status.clipboard) ||
          status.clipboard.some((n) => n < 1) ||
          (status.clipboard_cells === undefined &&
            status.clipboard.reduce((n, v) => n * v, 1) > 65536))) ||
      (status.clipboard_cells !== undefined &&
        (!status.clipboard ||
          !Number.isInteger(status.clipboard_cells) ||
          status.clipboard_cells < 1 ||
          status.clipboard_cells > 65536 ||
          status.clipboard_cells > status.clipboard.reduce((n, v) => n * v, 1))) ||
      (status.destination !== undefined &&
        (!status.pending ||
          !Array.isArray(status.destination) ||
          status.destination.length !== 2 ||
          !status.destination.every(xyz) ||
          status.destination[0].some((n, i) => n > status.destination![1][i]!))) ||
      (status.terrainConflict !== undefined
        ? status.terrainConflict !== true ||
          status.pending !== 0 ||
          status.destination !== undefined ||
          status.placement !== undefined ||
          status.built !== undefined ||
          status.instance_preview !== undefined ||
          typeof status.warning !== 'string' ||
          !status.warning.trim() ||
          status.warning.length > 4096
        : status.warning !== undefined &&
          (!status.pending || typeof status.warning !== 'string')) ||
      (status.placement !== undefined &&
        (!status.placement ||
          ![
            status.placement.added,
            status.placement.replaced,
            status.placement.cleared,
            status.placement.skipped,
            status.placement.conflicts,
          ].every((n) => Number.isInteger(n) && n >= 0) ||
          (status.placement.first_conflict !== undefined &&
            !xyz(status.placement.first_conflict)) ||
          (status.placement.conflict_reason !== undefined &&
            typeof status.placement.conflict_reason !== 'string'))) ||
      (status.assets !== undefined &&
        (!Array.isArray(status.assets) ||
          !status.assets.every(
            (a) =>
              a &&
              Number.isSafeInteger(a.id) &&
              Number.isInteger(a.version) &&
              typeof a.name === 'string' &&
              ['schem', 'litematic', 'nbt', 'mcstructure'].includes(a.format) &&
              ['java', 'bedrock'].includes(a.platform) &&
              xyz(a.size) &&
              xyz(a.source_offset) &&
              Array.isArray(a.warnings),
          ))) ||
      !Number.isSafeInteger(status.token) ||
      status.token < 1 ||
      !Number.isInteger(status.revision) ||
      status.revision < 0 ||
      status.revision > 4294967295 ||
      !Number.isInteger(status.pending) ||
      status.pending < 0 ||
      status.pending > 65536 ||
      ![status.dirty, status.undo, status.redo].every((x) => typeof x === 'boolean') ||
      (status.protected !== null &&
        (!Array.isArray(status.protected) ||
          status.protected.length !== 2 ||
          !status.protected.every(xyz) ||
          status.protected[0].some((v, i) => v > status.protected![1][i]!))) ||
      (status.terrain !== undefined && !isValidTerrainDocument(status.terrain)))
  )
    fail();
  if (
    !v ||
    v.version !== 1 ||
    ![
      'demo',
      'java',
      'bedrock',
      'schem',
      'litematic',
      'nbt',
      'project_java',
      'project_bedrock',
    ].includes(v.source) ||
    !xyz(v.min) ||
    !xyz(v.max) ||
    v.min.some((n, i) => v.max[i]! < n || v.max[i]! - n >= 512) ||
    !Array.isArray(v.pages) ||
    (!v.pages.length && !v.edit) ||
    v.pages.length > 640 ||
    !Array.isArray(v.palette) ||
    v.palette.length < (v.edit && !v.pages.length ? 1 : 2) ||
    v.palette.length > 8192 ||
    !v.palette.every(
      (m) =>
        m &&
        (m.layer === undefined || m.layer === 'cutout' || m.layer === 'blend') &&
        typeof m.id === 'string' &&
        Number.isSafeInteger(m.count) &&
        m.count >= 0 &&
        m.properties &&
        typeof m.properties === 'object' &&
        !Array.isArray(m.properties) &&
        Object.values(m.properties).every(
          (value) =>
            typeof value === 'string' || typeof value === 'boolean' || Number.isSafeInteger(value),
        ),
    ) ||
    !Number.isInteger(v.chunks) ||
    v.chunks < 0 ||
    v.chunks > 9 ||
    !Number.isInteger(v.secondary) ||
    v.secondary < 0
  )
    fail();
  let total = 0,
    parts = 0;
  for (const page of v.pages) {
    if (
      !page ||
      !xyz(page.at) ||
      !Array.isArray(page.quads) ||
      (!page.quads.length && !page.parts?.length)
    )
      fail();
    if (
      page.parts !== undefined &&
      (!Array.isArray(page.parts) ||
        !page.parts.every(
          (p) =>
            Array.isArray(p) &&
            p.length === 4 &&
            p.every(Number.isInteger) &&
            p[3] > 0 &&
            p[3] < v.palette.length &&
            p
              .slice(0, 3)
              .every(
                (x, i) =>
                  x >= 0 &&
                  x <= 15 &&
                  page.at[i]! * 16 + x >= v.min[i]! &&
                  page.at[i]! * 16 + x <= v.max[i]!,
              ),
        ))
    )
      fail();
    total += page.quads.length + (page.parts?.length ?? 0);
    parts += page.parts?.length ?? 0;
    if (total > 120000 || parts > 12000) fail();
    for (const q of page.quads) {
      if (
        !Array.isArray(q) ||
        q.length !== 7 ||
        !q.every(Number.isSafeInteger) ||
        q[3] < 0 ||
        q[3] > 5 ||
        q[4] < 1 ||
        q[5] < 1 ||
        q[6] < 1 ||
        q[6] >= v.palette.length
      )
        fail();
      const axis = q[3] >> 1;
      for (let i = 0; i < 3; i++) {
        const start = q[i]!;
        const end = start + [1, q[4], q[5]][(i + 3 - axis) % 3]!;
        const base = page.at[i]! * 16;
        if (start < 0 || end > 16 || base + start < v.min[i]! || base + end - 1 > v.max[i]!) fail();
      }
    }
  }
  return v;
}

export async function loadPreview(input: VoxelInput, slice?: Slice) {
  if (!isTauri()) {
    if (input.bytes.length !== 1 || input.bytes[0] !== 0 || slice)
      throw new Error('请在桌面版打开本地文件或筛选高度');
    return parsePreview(fixture);
  }
  const bytes = new Uint8Array(input.bytes.length + 9);
  const header = new DataView(bytes.buffer);
  bytes[0] = 1;
  header.setInt32(1, slice?.[0] ?? -2147483648, true);
  header.setInt32(5, slice?.[1] ?? 2147483647, true);
  bytes.set(input.bytes, 9);
  return parsePreview(await invoke('voxel_preview', bytes));
}
