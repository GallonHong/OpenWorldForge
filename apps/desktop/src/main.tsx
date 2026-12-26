import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Box,
  Boxes,
  BoxSelect,
  Undo2,
  Redo2,
  Save,
  FileOutput,
  Pencil,
  Camera,
  Columns2,
  Eye,
  FolderOpen,
  FilePlus2,
  Map as MapIcon,
  MapPinned,
  Workflow,
  Blocks,
  House,
  Focus,
  Gauge,
  Grid2x2,
  Hand,
  Keyboard,
  Layers,
  LockKeyhole,
  Maximize,
  Minimize,
  Mouse,
  MousePointer2,
  Mountain,
  PanelRight,
  PackageOpen,
  RotateCcw,
  SquareTerminal,
  Sun,
  TriangleAlert,
  ZoomIn,
} from 'lucide-react';
import {
  connect,
  guardDesktopClose,
  fileInput,
  assetInput,
  buildBrushTerrainAction,
  computeDefaultTerrainPlacement,
  createDefaultTerrainDocument,
  WebTerrainSession,
  type TerrainAction,
  type TerrainBrushTool,
  type TerrainFalloff,
  type TerrainSpace,
  importAsset,
  removeAsset,
  clearAssets,
  AssetLibraryStore,
  ThumbnailQueue,
  type LibraryVersionRef,
  type LinkedSource,
  type XYZ,
  editWorld,
  createProject,
  workplaneFor,
  selectionStep,
  type ProjectCreateIntent,
  maskAction,
  saveCopy,
  exportStructure,
  exportSchematic,
  type EditAction,
  type MaterialSelectionRecord,
  type Selection,
  loadPreview,
  regionInput,
  type Connection,
  type VoxelInput,
  type Slice,
} from '@owf/client';
import {
  createViewport,
  type BlockHit,
  type TerrainStrokeEvent,
  partIds,
  speeds,
  type CameraPose,
  type PartId,
  type SceneId,
  type View,
  type Mode,
  type Display,
} from '@owf/viewport';
import { ToolButton, Separator, Select, CommandMenu, Dialog } from '@owf/ui';
import '@owf/ui/styles.css';
import { Compass, type CompassHandle } from './Compass';
import { Outliner, Inspector } from './ScenePanels';
import { RoadPanel } from './RoadPanel';
import { DistrictPanel } from './DistrictPanel';
import { BlockPanel, WorldPanel, type LoadedWorld } from './WorldPanels';
import { Workspace, useWorkspace } from './Workspace';
import { EditPanel, ConfirmEdit, targetBox, adjacentBlock, type EditCommands } from './EditPanel';
import { AssetPanel } from './AssetPanel';
import { ProjectTemplatesWorkbench } from './project-templates';
import {
  recentProjects,
  recentInput,
  rememberProject,
} from '../../../packages/client/src/project-templates/recent';
import { useMaterials, MaterialWindow } from './Materials';
import { SelectionBar, useSelectionTools, type SelectedMask } from './SelectionTools';
import { TerrainPanel } from './TerrainPanel';
import { LIBRARY_DRAG_MIME, LibraryDrawer } from './LibraryDrawer';
import { Resources, useResources } from './Resources';
import { ArtworkPacks } from './BlockArtwork';
import { FreeBuildWorkbench, StructureExportForm } from './free-build';
import { useBuild } from './free-build/useBuild';
import { outputProjectStructure } from '../../../packages/client/src/free-build/output';
import { WorldBrowser } from './world-browser';
import { ExtractionStudio } from './extraction/ExtractionStudio';
import { recognitionSample } from '../../../packages/client/src/extraction/recognition-samples';
import { digest as sourceDigest } from '../../../packages/client/src/world-browser/source';
import {
  slot as extractionSlot,
  exampleShops,
  extractSelection,
  sourceBlocks,
  type Snapshot,
} from '../../../packages/client/src/extraction';
import { WorldPlanStudio, saveWorldPlan } from './world-planning/WorldPlanStudio';
import { worldPlanInput, type PlanDocument } from '@owf/client';
import { PlanningPanel } from './PlanningPanel';
import { DistrictRuntime } from './district-graph';
import './style.css';

type DialogName =
  | '操作指南'
  | '运行信息'
  | '资源包管理'
  | '方块库'
  | '新建工程'
  | '导出新结构'
  | '浏览完整世界'
  | '世界规划'
  | '单栋提取'
  | '选址与智能放置'
  | '街区生成图';
const modes = [
  ['select', '选择', MousePointer2, 'Q'],
  ['pan', '平移', Hand, 'P'],
  ['zoom', '缩放', ZoomIn, 'Z'],
] as const;
const views = { iso: '轴测', perspective: '透视', front: '正视', side: '侧视', top: '俯视' };
const speedLabels = Object.fromEntries(speeds.map((v, i) => [String(i), v + ' 格/秒']));
const slots = [1, 2, 3];
const shortcuts = [
  ['新建工程', 'Ctrl + N'],
  ['建造模式 · 放置或擦除', '左键拖动 / Shift + 左键'],
  ['建造 · 旋转、吸取、换槽', 'R / 中键 / 1–9'],
  ['框选方块 / 调整当前框', 'B 拖动 / Shift 单击'],
  ['框选添加 / 减去', 'Ctrl 或 Cmd / Alt 或 Option + 单击或拖动'],
  ['复制选区 / 预览粘贴', 'Ctrl + C / V'],
  ['应用 / 取消预览', 'Enter / Esc'],
  ['撤销 / 重做', 'Ctrl + Z / Y'],
  ['另存工程副本', 'Ctrl + S'],
  ['选择部件', '单击 / Q'],
  ['旋转视角', '左键拖动'],
  ['平移视角', '正交右键 / 透视中键 / P'],
  ['切换透视与轴测', 'V'],
  ['透视飞行', '按住右键 + WASD / QE'],
  ['飞行调速 / 临时加速', '右键 + 滚轮 / Shift'],
  ['记录 / 调用机位', 'Shift + 1–3 / 1–3'],
  ['缩放视角', '滚轮 / Z'],
  ['聚焦所选', 'F / 双击大纲项'],
  ['复位视角', 'Home'],
  ['切换网格', 'G'],
  ['线框模式', 'L'],
  ['切换侧栏', 'Shift + Space'],
  ['切换素材库', 'Ctrl + Space'],
  ['停靠面板', '拖动标题到左侧或右侧'],
  ['调整分隔条', '拖动 / 方向键 / 双击复位'],
  ['恢复默认布局', '窗口 → 重置工作区布局'],
  ['返回场景 / 关闭弹窗', 'Esc'],
];
function App() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const [world, setWorld] = useState<LoadedWorld>();
  const [block, setBlock] = useState<BlockHit | null>(null);
  const [range, setRange] = useState<Selection | null>(null);
  const editCommands = useRef<EditCommands>(null);
  const restoreSelection = useRef<{
    box: Selection | null;
    hit: BlockHit | null;
    mask?: SelectedMask;
    sparseDestination?: boolean;
  } | null>(null);
  const [boxing, setBoxing] = useState(false);
  const [exported, setExported] = useState<number>();
  const [exporting, setExporting] = useState(false);
  const [saved, setSaved] = useState('');
  const edit = world?.data.edit;
  const blank =
    world && (world.data.source === 'bedrock' || world.input.blueprint) && !world.data.pages.length
      ? { min: world.data.min, max: world.data.min }
      : null;
  const boxTarget = targetBox(block, range ?? blank);
  const [sessionKey, newSession] = useState(0);
  const pending = edit?.pending ?? 0;
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const compass = useRef<CompassHandle>(null);
  const viewer = useRef<ReturnType<typeof createViewport> | null>(null);
  const selection = useSelectionTools(
    viewer,
    edit?.token,
    boxTarget,
    setRange,
    setBlock,
    setLoadError,
  );
  const [connection, setConnection] = useState<Connection>();
  const [error, setError] = useState<string>();
  const [grid, setGrid] = useState(true);
  const [autoLod, setAutoLod] = useState(true);
  const [planDirty, setPlanDirty] = useState(false);
  const [lighting, light] = useState<'lit' | 'unlit'>('lit');
  const [wire, setWire] = useState(false);
  const [view, setView] = useState<View>('iso');
  const [flying, setFlying] = useState(false);
  const [speed, setSpeed] = useState(3);
  const [poses, setPoses] = useState<Record<number, CameraPose>>({});
  const [notice, setNotice] = useState('');
  const [mode, setMode] = useState<Mode>('select');
  const [terrainMode, setTerrainMode] = useState(false);
  const [terrainTool, setTerrainTool] = useState<TerrainBrushTool>('raise');
  const [terrainRadius, setTerrainRadius] = useState(3);
  const [terrainStrength, setTerrainStrength] = useState(0.75);
  const [terrainFalloff, setTerrainFalloff] = useState<TerrainFalloff>('smooth');
  const [terrainFlattenTarget, setTerrainFlattenTarget] = useState(66);
  const [terrainSpace, setTerrainSpace] = useState<TerrainSpace>({ kind: 'world' });
  const [terrainError, setTerrainError] = useState('');
  const webTerrain = useRef<WebTerrainSession | null>(null);
  if (!webTerrain.current) webTerrain.current = new WebTerrainSession();
  const [webTerrainSnap, setWebTerrainSnap] = useState(() => webTerrain.current!.snapshot());
  const [selected, choose] = useState<SceneId>('scene');
  const [hidden, hide] = useState<Set<PartId>>(new Set());
  const workspace = useWorkspace();
  const { visible: sidebar, toggle: toggleSidebar } = workspace;
  const [dialog, setDialog] = useState<DialogName>();
  const [extracted, setExtracted] = useState<Snapshot>();
  const [smart, setSmart] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [librarySelection, setLibrarySelection] = useState<{ id: number; target: XYZ }>();
  const masters = useRef(new Map<number, LinkedSource>());
  const libraryImports = useRef(new Map<string, number>());
  const libraryStore = useRef<AssetLibraryStore | null>(null);
  const libraryThumbs = useRef<ThumbnailQueue | null>(null);
  if (!libraryStore.current) {
    libraryStore.current = new AssetLibraryStore();
    libraryThumbs.current = new ThumbnailQueue(libraryStore.current);
  }
  const display: Display = wire ? 'wire' : lighting;
  const ready = !!connection && !error;
  const desktop = connection?.source === 'desktop';
  const closeGuard = useRef({ busy, changed: false });
  closeGuard.current = {
    busy,
    changed: !!edit?.dirty || !!pending || (dialog === '世界规划' && planDirty),
  };
  useEffect(() => {
    if (!desktop) return;
    const listen = guardDesktopClose(() => {
      if (closeGuard.current.busy) {
        setNotice('请等待当前操作完成');
        return false;
      }
      return (
        !closeGuard.current.changed ||
        window.confirm('当前工程有未保存的修改、草稿或预览。放弃修改并关闭？')
      );
    });
    void listen.catch(() => setLoadError('无法开启关闭提醒，请及时另存工程。'));
    return () => {
      void listen.then(
        (stop) => stop(),
        () => {},
      );
    };
  }, [desktop]);
  const resources = useResources(
    world?.data,
    viewer,
    desktop,
    libraryOpen || dialog === '世界规划',
  );
  const materials = useMaterials(edit, sessionKey, setNotice);
  const build = useBuild(
    viewer,
    edit,
    materials,
    !!(busy || pending || dialog || saved || libraryOpen || selection.checking),
    run,
    setLoadError,
    setNotice,
  );
  const projectBounds = workplaneFor(world?.data);
  const selectedSummary = selection.selected?.summary;
  const activeBox = selectedSummary
    ? selectedSummary.bounds
      ? { min: selectedSummary.bounds[0], max: selectedSummary.bounds[1] }
      : null
    : boxTarget;
  const hasGaps =
    !!selectedSummary &&
    (!activeBox ||
      selectedSummary.totalCells !==
        activeBox.min.reduce((p, v, i) => p * (activeBox.max[i]! - v + 1), 1));
  const [libraryNote, setLibraryNote] = useState('');
  function openStudio(
    name: '浏览完整世界' | '世界规划' | '选址与智能放置' | '导出新结构' | '街区生成图',
  ) {
    if (busy || pending || selection.checking) return;
    viewer.current?.cancelBuildStroke();
    setLoadError('');
    setDialog(name);
  }
  function inspectBuilding(src: Snapshot, automatic = false) {
    setSmart(automatic);
    sourceBlocks(src);
    viewer.current?.cancelBuildStroke();
    setLibraryOpen(false);
    setExtracted(src);
    setDialog('单栋提取');
  }
  async function currentSnapshot(spec: Parameters<typeof extractSelection>[2]) {
    if (!world || !edit) throw Error('工程已关闭');
    const src = await extractSelection(edit.token, edit.revision, spec, world.input.name);
    const input = world.input;
    // Persist only a digest. Distinguish separate projects containing an identical selection.
    const project =
      input.projectFolder ??
      (input.bytes.length ? await sourceDigest(input.bytes) : src.fingerprint);
    src.fingerprint = await sourceDigest(
      new TextEncoder().encode(JSON.stringify([input.name, project])),
    );
    return src;
  }
  async function inspectNearbyObject() {
    if (!world || !edit || !activeBox || busy || pending || selection.checking) return;
    const point = activeBox.min;
    const bounds = projectBounds ?? world.data;
    const min = point.map((n, i) => Math.max(n - 8, bounds.min[i]!)) as XYZ;
    const max = point.map((n, i) => Math.min(n + 8, bounds.max[i]!)) as XYZ;
    setBusy(true);
    setLoadError('');
    try {
      const selection = selectionStep(undefined, null, { min, max }, 'replace', false);
      const src = await currentSnapshot(selection);
      const focusSlot = extractionSlot(point, src.size, src.min);
      if (!src.cells.some(([i, p]) => i === focusSlot && p > 0))
        throw Error('请先点中一件家具或装饰的实心方块');
      inspectBuilding({ ...src, focusSlot }, true);
    } catch (e) {
      setLoadError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function extractActive(automatic = false) {
    if (!edit || !world || !activeBox || busy || pending || selection.checking) return;
    const spec =
      selection.selected?.spec ?? selectionStep(undefined, null, activeBox, 'replace', false);
    setBusy(true);
    setLoadError('');
    try {
      inspectBuilding(await currentSnapshot(spec), automatic);
    } catch (e) {
      setLoadError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function closeExtraction() {
    setDialog(undefined);
    setExtracted(undefined);
  }
  async function openExtractedCopy(file: File) {
    if (busy || pending || !mayLeave()) return;
    setBusy(true);
    try {
      const input = await fileInput(file);
      const data = await loadPreview(input);
      switchWorld({ input, data });
      closeExtraction();
    } finally {
      setBusy(false);
    }
  }
  function toggleBuild() {
    if (!edit || busy || pending) return;
    if (build.active) {
      tool('select');
      return;
    }
    setMode('select');
    setBoxing(false);
    setTerrainMode(false);
    setLibraryOpen(false);
    setLoadError('');
    setBlock(null);
    selection.reset();
    build.start();
  }
  const activePacks = useMemo(
    () => resources.layers.filter((l) => l.enabled).map((l) => l.pack),
    [resources.layers],
  );
  function openMaterials() {
    setLoadError('');
    setDialog('方块库');
  }
  const canFocus =
    ready && (selected === 'scene' ? hidden.size < partIds.length : !hidden.has(selected));
  const showAll = () => hide(new Set());
  const toggleGrid = () => setGrid((v) => !v);
  const toggleWire = () => setWire((v) => !v);
  function toggle(id: PartId) {
    hide((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function orient(next: View) {
    setView(next);
    viewer.current?.setView(next);
  }
  function focus(id: SceneId) {
    viewer.current?.focus(id);
  }
  function clearSelection() {
    if (world) viewer.current?.clearBlock();
    else choose('scene');
  }
  function tool(next: Mode, box = false) {
    build.stop();
    setTerrainMode(false);
    setBoxing(box);
    setMode(next);
  }
  const activeTerrainPending = edit ? pending : webTerrainSnap.pending;
  const activeTerrainDoc = edit
    ? (edit.terrain ?? createDefaultTerrainDocument())
    : webTerrainSnap.doc;
  function handleTerrainAction(op: TerrainAction) {
    setTerrainError('');
    if (edit) {
      void run({ action: 'terrain', op });
      return;
    }
    try {
      setWebTerrainSnap(webTerrain.current!.apply(op));
    } catch (reason) {
      setTerrainError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  function handleTerrainCommit() {
    setTerrainError('');
    if (edit) {
      void run({ action: 'commit' });
      return;
    }
    try {
      setWebTerrainSnap(webTerrain.current!.commit());
    } catch (reason) {
      setTerrainError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  function handleTerrainCancel() {
    setTerrainError('');
    if (edit) {
      void run({ action: 'cancel' });
      return;
    }
    setWebTerrainSnap(webTerrain.current!.cancel());
  }
  function handleTerrainUndo() {
    setTerrainError('');
    if (edit) {
      void run({ action: 'undo' });
      return;
    }
    try {
      setWebTerrainSnap(webTerrain.current!.undo());
    } catch (reason) {
      setTerrainError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  function handleTerrainRedo() {
    setTerrainError('');
    if (edit) {
      void run({ action: 'redo' });
      return;
    }
    try {
      setWebTerrainSnap(webTerrain.current!.redo());
    } catch (reason) {
      setTerrainError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  const terrainStrokeHandler = useRef<(stroke: TerrainStrokeEvent) => void>(() => {});
  terrainStrokeHandler.current = (stroke) => {
    if (!world || activeTerrainPending > 0 || busy) return;
    const anchor =
      terrainSpace.kind === 'object'
        ? activeTerrainDoc.objects.find((o) => o.id === terrainSpace.object_id)?.start
        : undefined;
    const op = buildBrushTerrainAction(terrainTool, stroke, {
      radius: terrainRadius,
      strength: terrainStrength,
      falloff: terrainFalloff,
      flattenTarget: terrainFlattenTarget,
      space: terrainSpace,
      anchor,
    });
    handleTerrainAction(op);
  };
  function setCorners(value: Selection | null) {
    selection.show(value);
  }
  async function handleImportAsset(file: File) {
    if (!edit || !world || busy) return;
    setBusy(true);
    setLoadError('');
    try {
      const payload = await assetInput(file);
      const meta = await importAsset(edit.token, payload);
      setWorld((prev) => {
        if (!prev || !prev.data.edit) return prev;
        const nextAssets = [...(prev.data.edit.assets ?? []), meta];
        return { ...prev, data: { ...prev.data, edit: { ...prev.data.edit, assets: nextAssets } } };
      });
      setNotice(`已导入素材 ${meta.name}（${meta.size.join('×')} · ${meta.block_count} 格）`);
    } catch (reason) {
      setLoadError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  async function handleRemoveAsset(assetId: number) {
    if (!edit || !world || busy) return;
    setBusy(true);
    setLoadError('');
    try {
      const data = await removeAsset(edit.token, assetId);
      viewer.current?.loadWorld(data, true, workplaneFor(data, world.slice));
      setWorld({ ...world, data });
    } catch (reason) {
      setLoadError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  async function handleClearAssets() {
    if (!edit || !world || busy) return;
    setBusy(true);
    setLoadError('');
    try {
      const data = await clearAssets(edit.token);
      viewer.current?.loadWorld(data, true, workplaneFor(data, world.slice));
      setWorld({ ...world, data });
    } catch (reason) {
      setLoadError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  async function handlePlaceFromLibrary(
    ref: LibraryVersionRef,
    dropTarget?: XYZ,
    asMaster = false,
  ) {
    const store = libraryStore.current;
    if (!edit || !world || busy || pending || !store) return;
    setBusy(true);
    setLoadError('');
    try {
      const detail = asMaster ? await store.getVersion(ref) : undefined;
      const key = ref.assetId + '@' + ref.version;
      const cached = edit.assets?.find((a) => a.id === libraryImports.current.get(key));
      const meta = cached ?? (await importAsset(edit.token, await store.toAssetPayload(ref)));
      if (!cached) {
        libraryImports.current.set(key, meta.id);
        setWorld({
          ...world,
          data: { ...world.data, edit: { ...edit, assets: [...(edit.assets ?? []), meta] } },
        });
      }
      const target = dropTarget ?? block?.at ?? boxTarget?.min ?? world.data.min;
      if (detail) {
        masters.current.set(meta.id, {
          asset_id: meta.id,
          asset_version: meta.version,
          library_id: ref.assetId,
          version: ref.version,
          name: detail.entry.name,
        });
        setLibraryOpen(false);
        setTerrainMode(false);
        if (!sidebar) toggleSidebar();
        setNotice(
          '母版 ' + detail.entry.name + ' · v' + ref.version + ' 已载入，选择关联放置或升级实例',
        );
      }
      setLibrarySelection({ id: meta.id, target });
      if (asMaster) return;
      await performEdit({
        action: 'tool',
        tool: {
          mode: 'place',
          asset_id: meta.id,
          asset_version: meta.version,
          target,
          anchor: [0, 0, 0],
          orientation: { rotation: 0, mirror: 'none', include_air: false },
          empty: true,
        },
      });
      setNotice('已预览 ' + meta.name + '，取消预览后可调整放置参数');
      await store.markUsed(ref.assetId).catch(() => setNotice('预览已生成，未能更新最近使用记录'));
    } catch (reason) {
      setLoadError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  async function run(action: EditAction, material?: MaterialSelectionRecord) {
    if (!edit || !world || busy) return;
    setBusy(true);
    setLoadError('');
    try {
      if (selection.checking) {
        setNotice('选区正在计算，请稍后重试');
        return;
      }
      await performEdit(
        selection.selected ? maskAction(action, selection.selected.spec) : action,
        material,
      );
    } catch (reason) {
      setLoadError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  async function performEdit(action: EditAction, material?: MaterialSelectionRecord) {
    if (!edit || !world) return;
    const data = await editWorld(edit.token, action, material);
    if (action.action === 'hotbar') {
      setWorld({ ...world, data: { ...world.data, edit: data.edit! } });
      setNotice('槽 ' + (action.index + 1) + (action.record ? ' 已更新' : ' 已清空'));
      return;
    }
    const slice = action.action === 'slice';
    if (action.action === 'copy') {
      setWorld({ ...world, data: { ...world.data, edit: data.edit! } });
      setNotice(
        '已复制 ' +
          (data.edit!.clipboard_cells ?? data.edit!.clipboard!.join(' × ')) +
          ' 格 · 点选目标后按 Ctrl + V',
      );
      tool('select');
      return;
    }
    const range: Slice | undefined = slice
      ? action.low === -2147483648 && action.high === 2147483647
        ? undefined
        : [action.low, action.high]
      : world.slice;
    viewer.current?.loadWorld(data, !slice, workplaneFor(data, range));
    setWorld({ ...world, data, slice: range });
    setBlock(null);
    if (
      (action.action === 'tool' ||
        action.action === 'instance' ||
        action.action === 'road' ||
        action.action === 'placement_preview' ||
        action.action === 'graph_preview' ||
        action.action === 'district') &&
      data.edit?.destination
    ) {
      restoreSelection.current = {
        box: boxTarget,
        hit: block,
        mask: selection.selected,
        sparseDestination:
          action.action === 'tool' &&
          ((action.tool.mode === 'move' && !!selection.selected) ||
            (action.tool.mode === 'paste' &&
              !!edit.clipboard_cells &&
              edit.clipboard_cells !== edit.clipboard?.reduce((n, v) => n * v, 1))),
      };
      const [min, max] = data.edit.destination;
      setCorners({ min, max });
    }
    if (action.action === 'cancel' && restoreSelection.current) {
      selection.show(
        restoreSelection.current.box,
        restoreSelection.current.mask,
        restoreSelection.current.hit ?? undefined,
      );
      setBlock(restoreSelection.current.hit);
    }
    if (action.action === 'commit' && restoreSelection.current?.sparseDestination) setCorners(null);
    if (
      selection.selected &&
      !data.edit?.pending &&
      ['commit', 'undo', 'redo', 'unlock'].includes(action.action)
    ) {
      void selection.measure(selection.selected.spec, undefined, data.edit?.token);
    }
    if (!data.edit?.pending) restoreSelection.current = null;
    if (action.action === 'protect') setCorners({ min: action.min, max: action.max });
    if (action.action === 'preview') setCorners({ min: action.stroke.min, max: action.stroke.max });
    if (slice) {
      selection.reset();
      setView('iso');
      setPoses({});
    }
    if (action.action === 'build')
      setNotice(
        (action.stroke.mode === 'place' ? '已放置 ' : '已擦除 ') +
          (data.edit?.built ?? 0) +
          ' 格 · Ctrl + Z 撤销',
      );
    if (action.action === 'commit')
      setNotice(
        edit.instance_preview
          ? (edit.instance_preview.previous === edit.instance_preview.version
              ? '已移动实例 #'
              : '已升级实例 #') +
              edit.instance_preview.instance_id +
              ' · ' +
              edit.instance_preview.changed +
              ' 格 · Ctrl + Z 撤销'
          : '已应用 ' + pending + ' 格 · Ctrl + Z 撤销',
      );
  }
  async function outputStructure(source: 'project' | 'selection', add: boolean) {
    if (!edit?.project || busy || pending || !projectBounds) return;
    const box = source === 'selection' ? activeBox : projectBounds;
    if (!box || (source === 'selection' && hasGaps)) return;
    const spec =
      source === 'selection'
        ? (selection.selected?.spec ?? selectionStep(undefined, null, box, 'replace', false))
        : undefined;
    setBusy(true);
    setExporting(true);
    setLoadError('');
    try {
      const result = await outputProjectStructure(
        edit,
        spec,
        add ? (libraryStore.current ?? undefined) : undefined,
      );
      setLibraryNote(result.libraryNote);
      setExported(box.min.reduce((p, v, i) => p * (box.max[i]! - v + 1), 1));
      setDialog(undefined);
      setSaved(result.path);
    } catch (e) {
      setLoadError(String(e));
    } finally {
      setBusy(false);
      setExporting(false);
    }
  }
  async function saveStructure() {
    if (
      !edit ||
      !world ||
      (world.data.source !== 'bedrock' && !world.input.blueprint) ||
      busy ||
      pending
    )
      return;
    setBusy(true);
    setExporting(true);
    setLoadError('');
    try {
      const [path, count] = world.input.blueprint
        ? await exportSchematic(edit.token, world.input.blueprint)
        : await exportStructure(edit.token);
      setExported(count);
      setSaved(path);
    } catch (reason) {
      setLoadError(String(reason));
    } finally {
      setBusy(false);
      setExporting(false);
    }
  }
  async function save() {
    if (!edit || !world || busy || pending) return;
    setBusy(true);
    setLoadError('');
    try {
      const path = await saveCopy(edit.token, world.input.projectFolder);
      if (edit.project) rememberProject(edit.project.displayName, path, world.input.projectFolder);
      setExported(undefined);
      setWorld({ ...world, data: { ...world.data, edit: { ...edit, dirty: false } } });
      setSaved(path);
    } catch (e) {
      setLoadError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function mayLeave() {
    return (
      (!edit?.dirty && !pending) || window.confirm('当前工程有未保存的修改或预览。放弃并切换场景？')
    );
  }
  function newDialog() {
    if (!desktop || busy || pending) return;
    setLoadError('');
    setDialog('新建工程');
  }
  async function startProject(intent: ProjectCreateIntent, folder: string) {
    if (busy || pending || !mayLeave()) return;
    setBusy(true);
    setLoadError('');
    try {
      const data = await createProject(intent, edit?.token, folder);
      switchWorld({
        input: { name: intent.displayName, bytes: new Uint8Array(), projectFolder: folder },
        data,
      });
      try {
        localStorage.setItem('owf.project.folder', folder);
      } catch {
        /* optional local preference */
      }
      setDialog(undefined);
      setNotice('已创建 ' + intent.displayName + ' · 在网格上点击可选择第一格');
    } catch (e) {
      setLoadError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function returnHome() {
    if (mayLeave()) switchWorld();
  }
  function switchWorld(next?: LoadedWorld) {
    libraryImports.current.clear();
    masters.current.clear();
    setLibrarySelection(undefined);
    restoreSelection.current = null;
    newSession((n) => n + 1);
    selection.reset();
    viewer.current?.loadWorld(next?.data ?? null, false, workplaneFor(next?.data, next?.slice));
    setWorld(next);
    setBlock(null);
    setLoadError('');
    setView('iso');
    setPoses({});
    setNotice('');
    tool('select');
    setRange(null);
    webTerrain.current = new WebTerrainSession();
    setWebTerrainSnap(webTerrain.current.snapshot());
    setTerrainError('');
    if (next) {
      const defaults = computeDefaultTerrainPlacement(
        { min: next.data.min, max: next.data.max },
        terrainFlattenTarget,
      );
      if (defaults.suggestedFlattenY !== terrainFlattenTarget) {
        setTerrainFlattenTarget(defaults.suggestedFlattenY);
      }
    }
    choose('scene');
    showAll();
    if (!sidebar && window.innerWidth > 740) toggleSidebar();
  }
  function districtExample() {
    if (!desktop || busy || pending) return;
    void openWorld(
      import('../../../packages/client/src/riverbend').then((m) => m.districtInput()),
      undefined,
      true,
    );
  }
  async function openPlanCopy(doc: PlanDocument) {
    if (busy || pending || !mayLeave()) return;
    setBusy(true);
    try {
      const input = await worldPlanInput(doc);
      saveWorldPlan(doc);
      setPlanDirty(false);
      const data = await loadPreview(input);
      switchWorld({ input, data });
      setDialog(undefined);
      setNotice('已打开独立的河谷规划蓝图 · 可编辑并另存');
    } finally {
      setBusy(false);
    }
  }
  async function openWorld(
    request: Promise<VoxelInput> | VoxelInput,
    slice?: Slice,
    showGraph = false,
  ) {
    if (!mayLeave()) {
      void Promise.resolve(request).catch(() => {});
      return;
    }
    setBusy(true);
    setLoadError('');
    try {
      const input = await request;
      const data = await loadPreview(input, slice);
      switchWorld({
        input: data.edit?.project ? { ...input, name: data.edit.project.displayName } : input,
        data,
        slice,
      });
      if (showGraph) setDialog('街区生成图');
      else if (dialog === '新建工程') setDialog(undefined);
    } catch (reason) {
      setLoadError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }
  const demo = () => void openWorld({ name: '石门遗址', bytes: new Uint8Array([0]) });
  function bookmark(slot: number, record: boolean) {
    const viewport = viewer.current;
    if (!viewport) return;
    if (record) {
      setPoses({ ...poses, [slot]: viewport.capture() });
      setNotice('已记录机位 ' + slot);
    } else if (poses[slot]) {
      viewport.restore(poses[slot]);
      setView(poses[slot].view);
      setNotice('已切换到机位 ' + slot);
    } else setNotice('机位 ' + slot + ' 为空，按 Shift + ' + slot + ' 记录');
  }
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(''), 1800);
    return () => clearTimeout(timeout);
  }, [notice]);
  function isolate() {
    if (selected !== 'scene') hide(new Set(partIds.filter((id) => id !== selected)));
  }
  useEffect(() => {
    const el = canvas.current!;
    let active = true;
    const lost = () => setError('三维视口连接中断，请重新加载。');
    el.addEventListener('webglcontextlost', lost);
    async function start() {
      try {
        const result = await connect();
        if (!active) return;
        viewer.current = createViewport(el, {
          ...build.events,
          onPick: choose,
          onBlock: setBlock,
          onSelection: (...args) => selection.events.current.apply(...args),
          onSelectionDrag: (...args) => selection.events.current.drag(...args),
          onFlight: setFlying,
          onSpeed: setSpeed,
          onRotate: (dirs) => compass.current?.rotate(dirs),
          onTerrainStroke: (stroke) => terrainStrokeHandler.current(stroke),
        });
        setConnection(result);
      } catch (err) {
        console.error(err);
        if (active) setError('无法初始化引擎或三维视口，请检查桌面服务和 WebGL 2 支持。');
      }
    }
    void start();
    return () => {
      active = false;
      el.removeEventListener('webglcontextlost', lost);
      viewer.current?.dispose();
      viewer.current = null;
    };
  }, []);
  useEffect(() => {
    viewer.current?.showGrid(grid);
  }, [grid]);
  useEffect(() => {
    viewer.current?.setLod(autoLod);
  }, [autoLod]);
  useEffect(() => {
    viewer.current?.setDisplay(display);
  }, [display]);
  useLayoutEffect(() => {
    viewer.current?.setMode(mode);
  }, [mode]);
  useLayoutEffect(() => {
    viewer.current?.setBoxMode(
      boxing && !terrainMode && !pending && !busy,
      boxing ? selection.mode : 'replace',
    );
  }, [boxing, terrainMode, pending, busy, selection.mode]);
  useLayoutEffect(() => {
    viewer.current?.setTerrainBrush(
      terrainMode && world && !activeTerrainPending && !busy
        ? {
            tool: terrainTool,
            radius: terrainRadius,
            strength: terrainStrength,
            falloff: terrainFalloff,
          }
        : null,
    );
  }, [
    terrainMode,
    world,
    activeTerrainPending,
    busy,
    terrainTool,
    terrainRadius,
    terrainStrength,
    terrainFalloff,
  ]);
  useEffect(() => {
    viewer.current?.showParts(hidden, selected);
  }, [hidden, selected]);

  // A shortcut immediately after the preview appears must see its token and pending
  // state. A passive effect can still be handling the previous frame on slow WebView2.
  useLayoutEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (!ready || dialog || saved || e.isComposing || e.repeat || e.defaultPrevented) return;
      // A native modal can temporarily lose focus when its submit button is disabled.
      if (document.querySelector('dialog:modal')) return;
      // Esc must work while Ctrl/Cmd or Alt is still held by a captured pointer.
      if (
        e.code === 'Escape' &&
        (viewer.current?.cancelBuildStroke() || viewer.current?.cancelSelectionDrag())
      ) {
        e.preventDefault();
        return;
      }
      if (e.altKey || flying) return;
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        target.closest('input,select,textarea,[contenteditable=true],[role=menu]')
      )
        return;
      if (e.ctrlKey || e.metaKey) {
        if (e.code === 'KeyN' && desktop) {
          e.preventDefault();
          newDialog();
          return;
        }
        if (e.code === 'Space') {
          e.preventDefault();
          setLibraryOpen((v) => !v);
          return;
        }
        if (!edit || busy || pending) return;
        if (e.code === 'KeyC' || e.code === 'KeyV') {
          e.preventDefault();
          if (!boxTarget) setNotice(e.code === 'KeyC' ? '请先选择要复制的方块' : '请点选粘贴目标');
          else if (e.code === 'KeyC') void run({ action: 'copy', source: boxTarget });
          else if (!edit.clipboard) setNotice('请先复制选区');
          else if (editCommands.current) editCommands.current.paste();
          else
            void run({
              action: 'tool',
              tool: {
                mode: 'paste',
                target: boxTarget.min,
                orientation: { mirror: 'none', rotation: 0, include_air: false },
                empty: false,
              },
            });
          return;
        }
        if (e.code === 'KeyS') {
          e.preventDefault();
          void save();
        }
        if (e.code === 'KeyZ' || e.code === 'KeyY') {
          e.preventDefault();
          const redo = e.code === 'KeyY' || e.shiftKey;
          if (redo ? edit.redo : edit.undo) void run({ action: redo ? 'redo' : 'undo' });
        }
        return;
      }
      if (build.active && (/^Digit[1-9]$/.test(e.code) || e.code === 'KeyR')) {
        e.preventDefault();
        if (!e.shiftKey) {
          if (e.code === 'KeyR') void build.rotate();
          else build.slot(Number(e.code.slice(-1)) - 1);
        }
        return;
      }
      if (/^Digit[123]$/.test(e.code)) {
        e.preventDefault();
        bookmark(Number(e.code.slice(-1)), e.shiftKey);
        return;
      }
      if (e.shiftKey && e.code === 'Space') {
        e.preventDefault();
        toggleSidebar();
        return;
      }
      if (e.shiftKey) return;
      switch (e.code) {
        case 'KeyB':
          if (edit && !pending) tool('select', true);
          break;
        case 'KeyT':
          if (world && !activeTerrainPending) {
            build.stop();
            setBoxing(false);
            setMode('select');
            setTerrainMode((v) => !v);
          }
          break;
        case 'Enter':
          if (terrainMode && !edit && webTerrainSnap.pending > 0) handleTerrainCommit();
          else if (pending) void run({ action: 'commit' });
          else return;
          break;
        case 'KeyV':
          orient(view === 'perspective' ? 'iso' : 'perspective');
          break;
        case 'KeyQ':
          tool('select');
          break;
        case 'KeyP':
          tool('pan');
          break;
        case 'KeyZ':
          tool('zoom');
          break;
        case 'KeyF':
          if (canFocus) focus(selected);
          break;
        case 'KeyG':
          toggleGrid();
          break;
        case 'KeyL':
          toggleWire();
          break;
        case 'Home':
          orient('iso');
          break;
        case 'Escape':
          if (pending) void run({ action: 'cancel' });
          else if (terrainError) setTerrainError('');
          else if (terrainMode && !edit && webTerrainSnap.pending > 0) handleTerrainCancel();
          else if (loadError) setLoadError('');
          else if (libraryOpen) setLibraryOpen(false);
          else clearSelection();
          break;
        default:
          return;
      }
      e.preventDefault();
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });

  const inspection = ready &&
    viewer.current && {
      selected,
      hidden,
      choose,
      toggle,
      showAll,
      focus,
      details: viewer.current.details,
    };
  return (
    <main className="ui-workspace">
      <header>
        <img width={28} height={28} src="/forge.svg" alt="" />
        <strong>OpenWorldForge</strong>
        <Separator />
        <nav aria-label="主菜单">
          <CommandMenu
            label="场景"
            items={[
              ...(desktop
                ? [
                    { label: '新建工程…', run: newDialog, disabled: busy || !!pending },
                    {
                      label: '世界规划…',
                      run: () => openStudio('世界规划'),
                      disabled: busy || !!pending,
                    },
                    { label: '打开世界或结构…', run: () => files.current?.click(), disabled: busy },
                    {
                      label: '提取当前选区…',
                      run: () => void extractActive(),
                      disabled: !edit || !activeBox || busy || !!pending || selection.checking,
                    },
                    {
                      label: '智能识别当前选区…',
                      run: () => void extractActive(true),
                      disabled: !edit || !activeBox || busy || !!pending || selection.checking,
                    },
                    {
                      label: '识别点中内饰 · 周围 8 格',
                      run: () => void inspectNearbyObject(),
                      disabled:
                        !edit ||
                        !activeBox ||
                        !activeBox.min.every((v, i) => v === activeBox.max[i]) ||
                        busy ||
                        !!pending ||
                        selection.checking,
                    },
                    {
                      label: '智能识别 · 连排商街',
                      run: () => inspectBuilding(recognitionSample('shops'), true),
                      disabled: busy || !!pending,
                    },
                    {
                      label: '智能识别 · 靠墙书桌',
                      run: () => inspectBuilding(recognitionSample('desk'), true),
                      disabled: busy || !!pending,
                    },
                    {
                      label: '共墙双店 · 分栋示例',
                      run: () => inspectBuilding(exampleShops(true)),
                      disabled: busy || !!pending,
                    },
                    {
                      label: '浏览完整世界…',
                      run: () => openStudio('浏览完整世界'),
                      disabled: busy || !!pending,
                    },
                    {
                      label: '选址与智能放置…',
                      run: () => openStudio('选址与智能放置'),
                      disabled: !edit || busy || !!pending,
                    },
                    {
                      label: '街区生成图…',
                      run: () => openStudio('街区生成图'),
                      disabled: busy || !edit || !!pending,
                    },
                    {
                      label: '街区示例 · 河湾街区',
                      run: districtExample,
                      disabled: busy || !!pending,
                    },
                    ...recentProjects().map((r) => ({
                      label: '最近工程 · ' + (r.folder ? r.folder + '/' : '') + r.name,
                      run: () => void openWorld(recentInput(r)),
                      disabled: busy || !!pending,
                    })),
                  ]
                : []),
              { label: '体素示例 · 石门遗址', run: demo, disabled: !ready || busy },
              ...(desktop
                ? [
                    {
                      label: '街区示例 · 河湾镇',
                      run: () =>
                        void openWorld(
                          import('../../../packages/client/src/riverbend').then((m) =>
                            m.riverbendInput(),
                          ),
                        ),
                      disabled: busy || !ready || !!pending,
                    },
                  ]
                : []),
              { label: '返回松林小屋', run: returnHome, disabled: !world || busy },
              { label: '聚焦所选', shortcut: 'F', run: () => focus(selected), disabled: !canFocus },
              { label: '仅显示所选', run: isolate, disabled: selected === 'scene' },
              { label: '显示全部部件', run: showAll, disabled: !hidden.size },
              { label: '清除选择', shortcut: 'Esc', run: clearSelection },
            ]}
          />
          <CommandMenu
            label="视图"
            items={[
              {
                label: '显示网格',
                checked: grid,
                shortcut: 'G',
                run: toggleGrid,
                disabled: !ready,
              },
              {
                label: '线框模式',
                checked: wire,
                shortcut: 'L',
                run: toggleWire,
                disabled: !ready,
              },
              {
                label: '远景自动 LOD',
                checked: autoLod,
                run: () => setAutoLod((value) => !value),
                disabled: !ready || wire,
              },
              { label: '复位视角', shortcut: 'Home', run: () => orient('iso'), disabled: !ready },
              {
                label: '透视视角',
                checked: view === 'perspective',
                shortcut: 'V',
                run: () => orient(view === 'perspective' ? 'iso' : 'perspective'),
                disabled: !ready,
              },
            ]}
          />
          <CommandMenu
            label="窗口"
            items={[
              ...workspace.items.map((item) => ({ ...item, disabled: item.disabled || !ready })),
              {
                label: '素材库',
                checked: libraryOpen,
                shortcut: 'Ctrl + Space',
                run: () => setLibraryOpen((v) => !v),
              },
              { label: '运行信息', run: () => setDialog('运行信息') },
              { label: '资源包管理', run: () => setDialog('资源包管理') },
            ]}
          />
          <CommandMenu
            label="帮助"
            items={[
              { label: '操作指南', run: () => setDialog('操作指南') },
              { label: '关于 OpenWorldForge', run: () => setDialog('运行信息') },
            ]}
          />
        </nav>
        <span className="doc-title">
          <Layers />
          <span>{world?.input.name ?? '松林小屋'}</span>
        </span>
        <span className={edit ? 'readonly working' : 'readonly'}>
          {edit ? <Pencil /> : <LockKeyhole />}
          {edit
            ? pending
              ? '修改预览'
              : edit.dirty
                ? '未保存 · r' + edit.revision
                : '工作副本 · r' + edit.revision
            : '只读示例'}
        </span>
      </header>
      <div className="main-tools" role="group" aria-label="场景工具">
        <input
          type="file"
          ref={files}
          hidden
          disabled={busy || !desktop}
          accept=".mca,.mcstructure,.schem,.nbt,.litematic,.owfedit"
          aria-label="选择世界文件"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (file) void openWorld(fileInput(file));
          }}
        />
        {desktop && (
          <ToolButton
            icon={FilePlus2}
            label="新建工程"
            disabled={!ready || busy || !!pending}
            shortcut="Ctrl+N"
            onClick={newDialog}
            compact={!!world}
          />
        )}
        <ToolButton
          icon={FolderOpen}
          label={desktop ? '打开世界' : '体素示例'}
          title={
            desktop
              ? '打开 Java 区域 (.mca)、蓝图 (.schem / .litematic / .nbt)、基岩版结构 (.mcstructure) 或工程副本 (.owfedit)'
              : '查看石门遗址 · 本地文件请用桌面版'
          }
          onClick={desktop ? () => files.current?.click() : demo}
          disabled={!ready || busy}
        />
        {desktop && (
          <ToolButton
            icon={MapIcon}
            label="浏览完整世界"
            title="只读浏览 Java、基岩版目录或 .mcworld"
            onClick={() => openStudio('浏览完整世界')}
            compact={!!world}
            disabled={busy || !!pending}
          />
        )}
        {edit && (
          <ToolButton
            icon={MapPinned}
            label="选址与智能放置"
            title="评估地形、比较仓库地基与接路方案"
            onClick={() => openStudio('选址与智能放置')}
            compact
            disabled={busy || !!pending || selection.checking}
          />
        )}
        {edit && (
          <ToolButton
            icon={Workflow}
            label="街区生成图"
            title="查看生成节点、约束与旧位置恢复"
            compact
            disabled={busy || !!pending}
            onClick={() => openStudio('街区生成图')}
          />
        )}
        <ToolButton
          icon={PackageOpen}
          compact={!!world}
          label="资源包"
          title="管理原版贴图与本地资源包"
          onClick={() => setDialog('资源包管理')}
          disabled={!ready || busy}
        />
        {desktop && edit && (
          <ToolButton
            label="方块库"
            icon={Boxes}
            title="搜索方块、调整状态与九槽快捷栏"
            disabled={busy || !!pending}
            onClick={openMaterials}
          />
        )}
        <Separator />
        <div className="mode-group">
          {modes.map(([id, label, icon, shortcut]) => (
            <ToolButton
              key={id}
              label={label}
              icon={icon}
              shortcut={shortcut}
              active={!build.active && !boxing && !terrainMode && mode === id}
              disabled={!ready}
              onClick={() => tool(id)}
            />
          ))}
          {edit && (
            <ToolButton
              label="建造"
              title="左键放置或拖铺，Shift 擦除，R 旋转"
              icon={Blocks}
              active={build.active}
              disabled={busy || !!pending || selection.checking}
              onClick={toggleBuild}
            />
          )}
          {edit && (
            <ToolButton
              label="框选"
              icon={BoxSelect}
              active={boxing && !terrainMode}
              shortcut="B"
              disabled={!!pending}
              onClick={() => tool('select', !boxing)}
            />
          )}
          {world && (
            <ToolButton
              label="地形"
              icon={Mountain}
              active={terrainMode}
              shortcut="T"
              disabled={busy || !!activeTerrainPending}
              onClick={() => {
                build.stop();
                setBoxing(false);
                setMode('select');
                setTerrainMode((v) => !v);
              }}
            />
          )}
        </div>
        {edit && (
          <>
            <Separator />
            <ToolButton
              icon={LockKeyhole}
              label={edit.protected ? '解除保护' : '锁定选区'}
              active={!!edit.protected}
              compact
              disabled={
                busy || !!pending || (!edit.protected && (!boxTarget || !!selection.selected))
              }
              onClick={() => {
                if (edit.protected) void run({ action: 'unlock' });
                else if (boxTarget) void run({ action: 'protect', ...boxTarget });
              }}
            />
            <ToolButton
              icon={Undo2}
              label="撤销"
              shortcut="Ctrl+Z"
              compact
              disabled={busy || !!pending || !edit.undo}
              onClick={() => void run({ action: 'undo' })}
            />
            <ToolButton
              icon={Redo2}
              label="重做"
              shortcut="Ctrl+Y"
              compact
              disabled={busy || !!pending || !edit.redo}
              onClick={() => void run({ action: 'redo' })}
            />
            <ToolButton
              icon={Save}
              label="另存工程"
              shortcut="Ctrl+S"
              disabled={busy || !!pending}
              onClick={() => void save()}
            />
            {edit.project && (
              <ToolButton
                icon={FileOutput}
                label="导出新结构"
                disabled={busy || !!pending || selection.checking}
                onClick={() => openStudio('导出新结构')}
              />
            )}
            {world?.input.blueprint && (
              <ToolButton
                icon={FileOutput}
                label="导出蓝图"
                title={'导出蓝图副本 (.' + world.data.source + ')'}
                disabled={busy || !!pending}
                onClick={() => void saveStructure()}
              />
            )}
            {world?.data.source === 'bedrock' && (
              <ToolButton
                icon={FileOutput}
                label="导出结构"
                title="导出基岩版结构副本 (.mcstructure)"
                disabled={busy || !!pending}
                onClick={() => void saveStructure()}
              />
            )}
          </>
        )}
        <Separator />
        <ToolButton
          label="聚焦所选"
          icon={Focus}
          shortcut="F"
          disabled={!canFocus}
          onClick={() => focus(selected)}
        />
        {world ? (
          <ToolButton label="返回小屋" icon={House} disabled={busy} onClick={returnHome} />
        ) : (
          <>
            <ToolButton
              label="仅显示所选"
              icon={Columns2}
              disabled={!ready || selected === 'scene'}
              onClick={isolate}
            />
            <ToolButton label="显示全部" icon={Eye} disabled={!hidden.size} onClick={showAll} />
          </>
        )}
        <div className="spacer" />
        <CommandMenu
          label="机位"
          items={[
            ...slots.map((n) => ({
              label: '调用机位 ' + n,
              shortcut: String(n),
              disabled: !ready || !poses[n],
              run: () => bookmark(n, false),
            })),
            ...slots.map((n) => ({
              label: (poses[n] ? '覆盖机位 ' : '记录机位 ') + n,
              shortcut: 'Shift + ' + n,
              disabled: !ready,
              run: () => bookmark(n, true),
            })),
          ]}
        />
        <ToolButton
          label="操作指南"
          icon={Keyboard}
          compact
          onClick={() => setDialog('操作指南')}
        />
        <Separator />
        <ToolButton
          label="大纲与细节"
          icon={PanelRight}
          active={sidebar}
          disabled={!ready}
          shortcut="Shift + Space"
          onClick={toggleSidebar}
        />
      </div>
      <Workspace
        workspace={workspace}
        outliner={
          world ? (
            <WorldPanel
              report={resources.report}
              key={JSON.stringify([
                world.input.name,
                world.input.slot,
                world.slice,
                world.data.min,
                world.data.max,
              ])}
              world={world}
              busy={busy || !!pending}
              desktop={desktop}
              chooseChunk={(slot) => void openWorld(regionInput(world.input.region!, slot))}
              clip={(slice) =>
                void run({
                  action: 'slice',
                  low: slice?.[0] ?? -2147483648,
                  high: slice?.[1] ?? 2147483647,
                })
              }
            />
          ) : (
            inspection && <Outliner {...inspection} />
          )
        }
        inspector={
          world ? (
            terrainMode ? (
              <TerrainPanel
                sourceLabel={edit ? '桌面 Rust 地形会话' : '网页模拟地形（非 IPC）'}
                doc={activeTerrainDoc}
                tool={terrainTool}
                radius={terrainRadius}
                strength={terrainStrength}
                falloff={terrainFalloff}
                flattenTarget={terrainFlattenTarget}
                space={terrainSpace}
                revision={edit ? edit.revision : webTerrainSnap.revision}
                pending={activeTerrainPending}
                canUndo={edit ? edit.undo : webTerrainSnap.undo}
                canRedo={edit ? edit.redo : webTerrainSnap.redo}
                busy={busy}
                error={terrainError || loadError}
                worldBounds={{ min: world.data.min, max: world.data.max }}
                onToolChange={setTerrainTool}
                onRadiusChange={setTerrainRadius}
                onStrengthChange={setTerrainStrength}
                onFalloffChange={setTerrainFalloff}
                onFlattenTargetChange={setTerrainFlattenTarget}
                onSpaceChange={setTerrainSpace}
                onAction={handleTerrainAction}
                onCommit={handleTerrainCommit}
                onCancel={handleTerrainCancel}
                onUndo={handleTerrainUndo}
                onRedo={handleTerrainRedo}
              />
            ) : (
              <BlockPanel
                building={build.active}
                editor={
                  edit && (
                    <>
                      {desktop && (
                        <RoadPanel
                          key={`road-${sessionKey}`}
                          busy={busy}
                          pending={!!pending}
                          token={edit.token}
                          box={range}
                          report={edit.road}
                          hit={block?.at}
                          min={world.data.min}
                          max={world.data.max}
                          run={run}
                        />
                      )}
                      {desktop && (
                        <DistrictPanel
                          key={`district-${sessionKey}`}
                          data={world.data}
                          busy={busy}
                          run={run}
                        />
                      )}
                      <AssetPanel
                        key={`asset-${sessionKey}`}
                        desktop={desktop}
                        busy={busy}
                        pending={pending}
                        scenePlatform={
                          world.data.source === 'bedrock' || world.data.source === 'project_bedrock'
                            ? 'bedrock'
                            : 'java'
                        }
                        assets={edit.assets ?? []}
                        librarySelection={librarySelection}
                        masters={masters.current}
                        instances={edit.instances ?? []}
                        box={range ?? (block ? { min: block.at, max: block.at } : null)}
                        selectBox={setCorners}
                        placement={edit.placement}
                        hit={block}
                        defaultTarget={block?.at ?? boxTarget?.min ?? world.data.min}
                        onImport={(file) => void handleImportAsset(file)}
                        onRemove={(id) => void handleRemoveAsset(id)}
                        onClear={() => void handleClearAssets()}
                        onRun={(action) => void run(action)}
                      />
                      <EditPanel
                        commands={editCommands}
                        materials={materials}
                        openMaterials={openMaterials}
                        key={sessionKey}
                        hit={block}
                        box={range ?? blank}
                        data={world.data}
                        run={run}
                        mask={selection.selected}
                        activate={selection.activate}
                        change={(box) =>
                          selection.selected ? selection.apply(box, 'adjust') : setCorners(box)
                        }
                        busy={busy || selection.checking}
                      />
                    </>
                  )
                }
                hit={block}
                data={world.data}
                focus={() => focus('scene')}
                report={resources.report}
              />
            )
          ) : (
            inspection && <Inspector {...inspection} />
          )
        }
      >
        <section
          className="viewport"
          aria-label="三维视口"
          data-mode={mode}
          data-flight={flying}
          data-box={boxing}
          data-build={build.active}
          onDragOver={(e) => {
            if (edit && e.dataTransfer.types.includes(LIBRARY_DRAG_MIME)) {
              e.preventDefault();
            }
          }}
          onDrop={(e) => {
            const raw = e.dataTransfer.getData(LIBRARY_DRAG_MIME);
            if (!raw || !edit || build.active) return;
            e.preventDefault();
            try {
              const ref = JSON.parse(raw) as LibraryVersionRef;
              if (typeof ref.assetId === 'string' && typeof ref.version === 'number') {
                const hit = viewer.current?.pickBlockAt(e.clientX, e.clientY);
                const target = hit
                  ? adjacentBlock(hit)
                  : viewer.current?.pickWorkplaneAt(e.clientX, e.clientY);
                if (!target) {
                  setNotice('请拖到方块表面或工作平面，或使用“放置”指定目标');
                  return;
                }
                void handlePlaceFromLibrary(ref, target);
              }
            } catch {
              setLoadError('无法解析拖入的素材引用');
            }
          }}
        >
          <canvas
            ref={canvas}
            tabIndex={-1}
            aria-label={world ? '方块世界视口' : '松林小屋三维示例'}
          />
          {busy && (
            <div className="notice" role="status">
              {exporting ? '正在核对原始结构并回读导出结果…' : '正在读取方块并生成网格…'}
            </div>
          )}
          {loadError && (
            <div className="notice" role="alert">
              <TriangleAlert />
              {loadError}
              <button onClick={() => setLoadError('')}>关闭</button>
            </div>
          )}
          {edit && build.active && !pending && (
            <FreeBuildWorkbench
              current={build.current}
              slots={build.slots}
              activeSlot={build.activeSlot}
              packs={activePacks}
              busy={busy}
              onCatalog={openMaterials}
              onRotate={() => void build.rotate()}
              onSlot={build.slot}
              status={build.status}
            />
          )}
          {edit && boxing && !terrainMode && !pending && (
            <SelectionBar tools={selection} disabled={busy} />
          )}
          <Compass ref={compass} />
          {pending > 0 && (
            <ConfirmEdit
              count={edit?.instance_preview?.changed ?? pending}
              busy={busy}
              run={run}
              warning={edit?.warning}
            />
          )}
          {error ? (
            <div className="notice" role="alert">
              <TriangleAlert />
              {error}
              <button onClick={() => location.reload()}>重新加载</button>
            </div>
          ) : !ready ? (
            <div className="notice" role="status">
              正在启动视口…
            </div>
          ) : (
            <>
              <div className="viewport-controls">
                <div className="floating">
                  <Select
                    label="切换视角"
                    value={view}
                    icon={Camera}
                    options={views}
                    onChange={orient}
                  />
                  <Separator />
                  <Select
                    label="光照模式"
                    icon={Sun}
                    value={display}
                    options={{ lit: '光照', unlit: '无光照', wire: '线框' }}
                    onChange={(value) => {
                      if (value !== 'wire') light(value);
                      setWire(value === 'wire');
                    }}
                  />
                </div>
                <div className="floating">
                  <ToolButton
                    label="网格"
                    shortcut="G"
                    icon={Grid2x2}
                    active={grid}
                    compact
                    onClick={toggleGrid}
                  />
                  <ToolButton
                    label="线框"
                    shortcut="L"
                    icon={Boxes}
                    active={wire}
                    compact
                    onClick={toggleWire}
                  />
                  <Separator />
                  <ToolButton
                    label="复位视角"
                    shortcut="Home"
                    icon={RotateCcw}
                    compact
                    onClick={() => orient('iso')}
                  />
                  <ToolButton
                    label={sidebar ? '最大化视口' : '还原视口'}
                    compact
                    icon={sidebar ? Maximize : Minimize}
                    onClick={toggleSidebar}
                  />
                </div>
              </div>
              {view === 'perspective' && (
                <div className="floating flight-speed">
                  <Select
                    label="飞行速度"
                    icon={Gauge}
                    value={String(speed)}
                    options={speedLabels}
                    onChange={(value) => viewer.current?.setSpeed(Number(value))}
                  />
                </div>
              )}
              {notice && (
                <div className="pose-notice" role="status">
                  {notice}
                </div>
              )}
              <div className="hint">
                <Mouse />
                {flying
                  ? 'WASD 移动 · Q 降 E 升'
                  : boxing
                    ? 'Ctrl 添加 · Alt 减去 · Shift 调整'
                    : mode === 'select'
                      ? '单击选择 · 拖动旋转'
                      : mode === 'pan'
                        ? '拖动平移'
                        : '上下拖动缩放'}
                <Separator />
                {flying ? 'Shift 加速' : view === 'perspective' ? '按住右键飞行' : '右键平移'}
                <Separator />
                {flying ? '滚轮调速' : '滚轮缩放'}
              </div>
            </>
          )}
        </section>
      </Workspace>
      <ArtworkPacks.Provider value={activePacks}>
        <LibraryDrawer
          open={libraryOpen}
          store={libraryStore.current!}
          thumbs={libraryThumbs.current!}
          canPlace={!!edit && desktop}
          busy={busy || !!pending}
          onClose={() => setLibraryOpen(false)}
          onPlace={(ref) => void handlePlaceFromLibrary(ref)}
          onMaster={(ref) => void handlePlaceFromLibrary(ref, undefined, true)}
          onNotice={setNotice}
        />
      </ArtworkPacks.Provider>
      <footer>
        <ToolButton
          label="素材库"
          icon={PackageOpen}
          active={libraryOpen}
          shortcut="Ctrl + Space"
          onClick={() => setLibraryOpen((v) => !v)}
        />
        <Separator />
        <ToolButton label="运行信息" icon={SquareTerminal} onClick={() => setDialog('运行信息')} />
        <Separator />
        {ready && connection && (
          <span className="stats">
            <Box />
            {world
              ? world.data.palette.reduce((sum, m) => sum + m.count, 0).toLocaleString() + ' 个方块'
              : partIds.length - hidden.size + ' / ' + partIds.length + ' 部件可见'}
            {block && <code>XYZ　{block.at.join('  ')}</code>}
          </span>
        )}
        <div className="spacer" />
        {world && (
          <ToolButton
            icon={PackageOpen}
            label={
              resources.busy
                ? '加载材质…'
                : resources.error
                  ? '资源异常'
                  : resources.summary
                    ? '贴图 ' + resources.summary
                    : '示意色'
            }
            onClick={() => setDialog('资源包管理')}
          />
        )}
        {workspace.unsaved && (
          <span className="layout-warning" role="alert">
            布局仅本次有效
          </span>
        )}
        <span role="status" data-source={connection?.source}>
          <em className={error ? 'bad' : ready ? 'ok' : ''} />
          {error
            ? '启动失败'
            : !connection
              ? '正在连接'
              : connection.source === 'desktop'
                ? 'Rust 引擎已连接'
                : '浏览器模拟数据'}
        </span>
        {ready && connection && (
          <>
            <Separator />
            <span>WebGL 2</span>
            <Separator />
            <span>v{connection.info.engineVersion}</span>
          </>
        )}
      </footer>
      {saved && (
        <Dialog
          title={
            exported === undefined
              ? '工程副本已保存'
              : world?.input.blueprint || edit?.project?.platform === 'java'
                ? 'Java 蓝图已导出'
                : '基岩版结构已导出'
          }
          onClose={() => {
            setSaved('');
            setLibraryNote('');
          }}
        >
          {exported === undefined ? (
            <p>用“打开世界”重新打开此文件，可继续撤销和重做。原始游戏文件保持不变。</p>
          ) : edit?.project ? (
            <>
              <p>已回读验证 · {exported.toLocaleString()} 格，包含显式空气。工程保存状态未改变。</p>
              {libraryNote && <p>{libraryNote}</p>}
            </>
          ) : (
            <p>
              已回读验证 · {exported.toLocaleString()}{' '}
              格净修改。原结构保持不变。导出文件不包含撤销历史，保留历史请另存工程。
            </p>
          )}
          <code className="saved-path">{saved}</code>
        </Dialog>
      )}
      {dialog === '单栋提取' && extracted ? (
        <ExtractionStudio
          src={extracted}
          library={libraryStore.current ?? undefined}
          smart={smart}
          onClose={closeExtraction}
          onOpen={openExtractedCopy}
          onStore={async (name, bytes) => {
            if (!libraryStore.current) throw new Error('素材库不可用');
            await libraryStore.current.addAsset({ name, bytes, tags: ['建筑提取'] });
          }}
        />
      ) : dialog === '世界规划' ? (
        <ArtworkPacks.Provider value={activePacks}>
          <WorldPlanStudio
            library={libraryStore.current ?? undefined}
            onClose={() => {
              setPlanDirty(false);
              setDialog(undefined);
            }}
            onCopy={openPlanCopy}
            onDirty={setPlanDirty}
          />
        </ArtworkPacks.Provider>
      ) : dialog === '浏览完整世界' ? (
        <Dialog title={dialog} onClose={() => setDialog(undefined)}>
          <div className="world-window">
            <WorldBrowser onExtract={inspectBuilding} onClose={() => setDialog(undefined)} />
          </div>
        </Dialog>
      ) : dialog === '街区生成图' && world && edit ? (
        <Dialog
          title={dialog}
          onClose={() => {
            if (!busy) setDialog(undefined);
          }}
        >
          <DistrictRuntime
            world={world}
            busy={busy}
            error={loadError}
            run={run}
            onExample={districtExample}
            onClose={() => setDialog(undefined)}
          />
        </Dialog>
      ) : dialog === '选址与智能放置' && world && edit ? (
        <Dialog
          title={dialog}
          onClose={() => {
            if (!busy) setDialog(undefined);
          }}
        >
          <PlanningPanel
            world={world}
            selection={activeBox}
            hasHoles={hasGaps}
            onImport={handleImportAsset}
            busy={busy}
            run={run}
            error={loadError}
            onClose={() => setDialog(undefined)}
            focus={(box) => {
              setBlock(null);
              selection.show(box);
              viewer.current?.focus('scene');
            }}
          />
        </Dialog>
      ) : dialog === '导出新结构' && edit?.project && projectBounds ? (
        <Dialog
          title={dialog}
          onClose={() => {
            if (!busy) setDialog(undefined);
          }}
        >
          <StructureExportForm
            project={projectBounds}
            selection={activeBox}
            hasHoles={hasGaps}
            platform={edit.project.platform}
            version={edit.project.version}
            busy={busy}
            error={loadError}
            onCancel={() => setDialog(undefined)}
            onExport={(choice, add) => void outputStructure(choice, add)}
          />
        </Dialog>
      ) : dialog === '新建工程' ? (
        <Dialog
          title="新建工程"
          onClose={() => {
            if (!busy) setDialog(undefined);
          }}
        >
          <ProjectTemplatesWorkbench
            onCreate={(intent, folder) => void startProject(intent, folder)}
            onRecent={(r) => void openWorld(recentInput(r))}
            busy={busy}
            error={loadError}
            onCancel={() => setDialog(undefined)}
            onExample={() => {
              setDialog(undefined);
              demo();
            }}
            onOpen={() => {
              setDialog(undefined);
              files.current?.click();
            }}
          />
        </Dialog>
      ) : dialog === '方块库' ? (
        <MaterialWindow
          tools={materials}
          busy={busy}
          packs={activePacks}
          error={loadError}
          close={() => setDialog(undefined)}
          assign={(index, record) => void run({ action: 'hotbar', index, record })}
        />
      ) : dialog === '资源包管理' ? (
        <Resources
          state={resources}
          close={() => setDialog(undefined)}
          hasWorld={!!world}
          preview={() => {
            setDialog(undefined);
            demo();
          }}
        />
      ) : (
        dialog && (
          <Dialog title={dialog} onClose={() => setDialog(undefined)}>
            {dialog === '操作指南' ? (
              shortcuts.map(([name, key]) => (
                <div className="shortcut" key={name}>
                  {name}
                  <kbd>{key}</kbd>
                </div>
              ))
            ) : (
              <>
                <strong>OpenWorldForge · 视口预览</strong>
                <p>
                  {edit
                    ? '正在编辑本地工作副本，源文件保持不变。'
                    : '当前场景只用于查看，显隐和选择仅影响本次预览。'}
                </p>
                <p>蓝图读写采用 Archivox 2.0.2 · © 2026 ariamather · Apache-2.0</p>
                <p>
                  <a href="/licenses/Archivox-LICENSE.txt" target="_blank" rel="noreferrer">
                    许可
                  </a>{' '}
                  ·{' '}
                  <a href="/licenses/Archivox-NOTICE.txt" target="_blank" rel="noreferrer">
                    来源声明
                  </a>
                </p>
                {connection && (
                  <p>
                    {connection.source === 'desktop' ? 'Tauri · Rust' : '浏览器 · 模拟数据'} v
                    {connection.info.engineVersion} · 协议 v{connection.info.protocolVersion} ·
                    页边长 {connection.info.pageEdge} 格
                  </p>
                )}
                <p>{error ?? (ready ? 'WebGL 2 · 视口已就绪' : '正在启动…')}</p>
              </>
            )}
          </Dialog>
        )
      )}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
