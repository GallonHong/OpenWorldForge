import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  InputSettingsDialog,
  ViewportMenu,
  type ViewportMenuProps,
} from './input/InputSettingsDialog';
import { useProjectDrafts, RecentDrafts } from './drafts/ProjectDrafts';
import { ContextBar, ToolBarHost } from './editor/ContextBar';
import { useWorldFloor } from './world-browser/WorldFloor';
import { EditorHistory } from './editor/history';
import {
  useEditorSelection,
  EditorSelectionPanel,
  SelectionActions,
  SelectionDetail,
  type SelectionMode,
} from './extraction/EditorSelection';
import { GroupPanel, groupAt } from './extraction/GroupPanel';
import {
  type LiveWorldHost,
  type LiveWindow,
  type WorldMode,
  frameEntry,
  readLiveSelection,
  restoreWindow,
} from './world-browser/live';
import { createRoot } from 'react-dom/client';
import {
  Box,
  Boxes,
  BoxSelect,
  Trees,
  ScanLine,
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
  terrainFeedbackFor,
  streetFeedbackFor,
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
  getInputSettings,
  subscribeInputSettings,
  flightHint,
  buildHint,
  keyLabel,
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
import { Workspace, useWorkspace, Detachable } from './Workspace';
import { ProjectSave, type SaveLocation } from './editor/ProjectSave';
import { exportWorldCopy, type WorldCopy } from '../../../packages/client/src/world-export';
import {
  EditPanel,
  ConfirmEdit,
  targetBox,
  adjacentBlock,
  brushes,
  type EditCommands,
} from './EditPanel';
import { GroupMotion, type MotionCommands } from './editor/GroupMotion';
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
import { isWorldFile, readWorldDrop } from './world-browser/world-launch';
import { ExtractionStudio } from './extraction/ExtractionStudio';
import { recognitionSample } from '../../../packages/client/src/extraction/recognition-samples';
import { digest as sourceDigest } from '../../../packages/client/src/world-browser/source';
import { flushSelectionJournal } from './extraction/selection-journal';
import {
  slot as extractionSlot,
  exampleShops,
  extractSelection,
  sourceBlocks,
  type Snapshot,
} from '../../../packages/client/src/extraction';
import { WorldPlanStudio, saveWorldPlan } from './world-planning/WorldPlanStudio';
import { McpHub, McpShortcut, StudioBoundary } from './mcp/McpControls';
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
  | '视口与按键'
  | '最近工程'
  | '保存世界工程'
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
  const pointerStart = useRef<[number, number] | undefined>(undefined);
  const [sourceKey, setSourceKey] = useState('');
  const [selectionOrigin, setSelectionOrigin] = useState<string>();
  const [browser, setBrowser] = useState<{
    mode: WorldMode;
    title?: string;
    files?: File[];
    readOnly?: boolean;
    key: string;
    intent: LiveWorldHost['intent'];
  }>();
  const live = useRef<LiveWindow | undefined>(undefined);
  const returnFiles = useRef<readonly File[] | undefined>(undefined);
  const dropTask = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => dropTask.current?.abort(), []);
  const showMap = useRef<(() => void) | undefined>(undefined);
  const clickEpoch = useRef(0);
  const navigation = useRef<LiveWorldHost['navigation']['current']>(undefined);
  const locate = useRef<LiveWorldHost['locate']['current']>(undefined);
  const [streaming, setStreaming] = useState(false);
  const overlay = !!browser && (browser.mode !== '3d' || !!browser.readOnly);
  const [annotation, setAnnotation] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [context, setContext] = useState<Omit<ViewportMenuProps, 'items' | 'onClose'>>();
  const [spectator, setSpectator] = useState({ active: false, released: false });
  const [buildAction, setBuildAction] = useState<'place' | 'erase'>('place');
  const inputSettings = useSyncExternalStore(subscribeInputSettings, getInputSettings);
  const history = useRef(new EditorHistory());
  const [savingBeforeClose, lockClose] = useState(false);
  const [planSection, setPlanSection] = useState<'地形' | '生态' | '程序化'>('地形');
  const [block, setBlock] = useState<BlockHit | null>(null);
  const [range, setRange] = useState<Selection | null>(null);
  const editCommands = useRef<EditCommands>(null);
  const motion = useRef<MotionCommands>(null);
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
  const [worldCopy, setWorldCopy] = useState<WorldCopy>();
  const [exportProgress, describeExport] = useState('');
  const exportController = useRef<AbortController | undefined>(undefined);
  const edit = world?.data.edit;
  const blank =
    world && (world.data.source === 'bedrock' || world.input.blueprint) && !world.data.pages.length
      ? { min: world.data.min, max: world.data.min }
      : null;
  const boxTarget = targetBox(block, range ?? blank);
  const [sessionKey, newSession] = useState(0);
  const pending = edit?.pending ?? 0;
  const [running, setBusy] = useState(false);
  const busy = running || streaming || savingBeforeClose;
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
  const [rendererWarning, setRendererWarning] = useState('');
  const [rendererRevision, markRenderer] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [restarting, setRestarting] = useState(false);
  const resumeCamera = useRef<CameraPose | undefined>(undefined);
  const lastDeviceRetry = useRef(-Infinity);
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
  const [focusGroups, focusGroupIds] = useState<number[]>([]);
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
  const [toolHost, setToolHost] = useState<HTMLDivElement | null>(null);
  const { visible: sidebar, toggle: toggleSidebar } = workspace;
  const [dialog, setDialog] = useState<DialogName>();
  const [mcpHub, setMcpHub] = useState(false);
  const [mcpStart, setMcpStart] = useState<'planning' | 'extraction'>();
  const mcpRequest = useRef(0);
  const [extracted, setExtracted] = useState<Snapshot>();
  const [smart, setSmart] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [placement, specify] = useState<{ at: XYZ; token: number; revision: number }>();
  const stalePlacement =
    !!placement && (edit?.token !== placement.token || edit.revision !== placement.revision);
  useLayoutEffect(() => {
    if (!libraryOpen) specify(undefined);
  }, [libraryOpen]);
  const [libraryFocus, focusAsset] = useState<LibraryVersionRef & { name: string }>();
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
  const ready = !!connection && !error && !restarting;
  const desktop = connection?.source === 'desktop';
  const drafts = useProjectDrafts({
    sourceKey,
    name: world?.input.name ?? '',
    draftStamp: world?.input.draftStamp,
    edit,
  });
  const closeGuard = useRef({ busy, planDirty: false });
  closeGuard.current = { busy, planDirty: dialog === '世界规划' && planDirty };
  useEffect(() => {
    if (!desktop) return;
    const listen = guardDesktopClose(async () => {
      if (closeGuard.current.busy) {
        setNotice('请等待当前操作完成');
        return false;
      }
      if (
        closeGuard.current.planDirty &&
        !window.confirm(
          '当前规划尚未保存。关闭将放弃本次规划，工程修改会保留在本机草稿中。继续关闭？',
        )
      )
        return false;
      lockClose(true);
      const ok = await Promise.all([drafts.flush(), flushSelectionJournal()]).then(
        ([saved]) => saved,
        () => false,
      );
      if (!ok) {
        lockClose(false);
        setLoadError('草稿保存失败，已保留窗口。请重试或另存工程。');
      }
      return ok;
    });
    void listen.catch(() => setLoadError('无法开启关闭提醒，请及时另存工程。'));
    return () => {
      void listen.then(
        (stop) => stop(),
        () => {},
      );
    };
  }, [desktop, drafts.flush]);
  const resources = useResources(
    world?.data,
    viewer,
    desktop,
    libraryOpen || dialog === '世界规划' || dialog === '单栋提取' || detailOpen,
    rendererRevision,
  );
  const materials = useMaterials(edit, sessionKey, setNotice);
  const build = useBuild(
    viewer,
    edit,
    materials,
    !!(
      !ready ||
      busy ||
      pending ||
      dialog ||
      saved ||
      overlay ||
      libraryOpen ||
      selection.checking
    ),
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
  const finite = !!world && !edit?.worldProject && !world.input.region;
  const picked = useEditorSelection({
    edit,
    prepareGroup:
      live.current && edit?.worldProject
        ? (bounds, signal) => {
            const w = live.current;
            if (!w) throw Error('存档已切换');
            return w.session.prepareGroup(w.view, bounds, signal);
          }
        : undefined,
    sourceKey: edit ? sourceKey : '',
    selectionOrigin,
    revision: edit?.revision ?? 0,
    detailEnabled: !!(
      detailOpen &&
      edit &&
      !pending &&
      !busy &&
      !overlay &&
      !dialog &&
      !build.active
    ),
    enabled: !!(
      annotation &&
      edit &&
      !pending &&
      !busy &&
      !overlay &&
      !dialog &&
      !terrainMode &&
      !build.active &&
      mode === 'select'
    ),
    limits: finite ? (projectBounds ?? world?.data) : undefined,
    finiteBlueprint: finite,
    async observe(bounds, signal) {
      if (live.current && edit?.worldProject)
        return readLiveSelection(live.current, edit.worldProject, bounds, signal);
      const [min, max] = bounds;
      return currentSnapshot(selectionStep(undefined, null, { min, max }, 'replace', false));
    },
    library: libraryStore.current ?? undefined,
    onHistory: (event) => history.current.push(event),
    onSaved: (r) => setNotice('已加入素材库 · ' + r.name + ' v' + r.version),
    onViewAsset: (r) => {
      specify(undefined);
      focusAsset({ ...r });
      setLibraryOpen(true);
    },
    onUndo: () => void run({ action: 'undo' }),
    onRedo: () => void run({ action: 'redo' }),
    onLocate: locateEditorCell,
  });
  function locateEditorCell(at: XYZ, label = '需核对的方块') {
    const go = () => {
      const v = viewer.current;
      if (!v) return;
      v.cancelGesture();
      const pose = v.capture(),
        frame = v.worldFrame();
      const target = at.map((n, i) => n + 0.5 - frame.origin[i]!) as XYZ;
      const offset = pose.position.map((n, i) => n - pose.target[i]!) as XYZ;
      const perspective = pose.view === 'perspective';
      const scale = perspective ? 10 / Math.max(0.001, Math.hypot(...offset)) : 1;
      const position = target.map((n, i) => n + offset[i]! * scale) as XYZ;
      // Recenter the existing view without changing a top view into an
      // unlabelled oblique view. The current selection and tool stay intact.
      const zoom = perspective
        ? pose.zoom
        : Math.max(
            pose.zoom,
            Math.min(24, (pose.zoom * 24) / Math.max(0.001, frame.pixelsPerBlock)),
          );
      v.restore({ ...pose, target, position, zoom });
      setNotice('已定位到' + label + ' · ' + at.join(', '));
    };
    const current = edit?.worldProject;
    if (
      current &&
      [at[0], at[2]].some((n, i) => Math.abs(Math.floor(n / 16) - current.center[i]!) > 1)
    ) {
      if (busy || pending || !locate.current) {
        setNotice('目标在当前窗口外，请先结束预览或等待操作完成后重试');
        return;
      }
      locate.current(at, go);
    } else go();
  }
  const inGroup = useMemo(
    () => (block ? groupAt(edit, block.at) : undefined),
    [edit?.groups, block],
  );
  const canUndo = history.current.can('undo', edit) && !picked.busy;
  const canRedo = history.current.can('redo', edit) && !picked.busy;
  const buildRef = useRef(build);
  buildRef.current = build;
  useLayoutEffect(() => {
    const aimLabels: Record<SelectionMode, string> = {
      building: '识别整栋',
      object: '识别内饰',
      positive: '加正点',
      negative: '加负点',
      shared: '标记共用部分',
      erase: '移除标记',
      single: '选择方块',
      visible: '框选可见面',
      volume: '指定三维选框一角',
    };
    viewer.current?.setSmartSelection(picked.config, aimLabels[picked.mode]);
  }, [picked.config, picked.mode, ready]);
  useLayoutEffect(() => {
    const highlighted = new Map<string, number>();
    if (terrainMode && planSection === '程序化')
      for (const group of edit?.groups ?? []) {
        if (focusGroups.includes(group.id))
          for (const p of group.cells) highlighted.set(p.join(','), 0x5bb7ff);
      }
    viewer.current?.setSmartMask(
      annotation ? picked.colors : highlighted.size ? highlighted : null,
    );
  }, [picked.colors, annotation, ready, edit?.token, focusGroups, terrainMode, planSection]);
  useLayoutEffect(() => {
    viewer.current?.setBuildAction(buildAction);
  }, [buildAction, build.active, ready]);
  function startSelection(next: SelectionMode = 'building') {
    if (!edit || pending || busy || overlay) return;
    tool('select');
    selection.reset();
    setBlock(null);
    setAnnotation(true);
    picked.setMode(next);
    if (!sidebar) toggleSidebar();
  }
  function openBrowser(files?: File[], intent: LiveWorldHost['intent'] = 'open') {
    if (busy || pending || selection.checking) return;
    viewer.current?.cancelBuildStroke();
    viewer.current?.setSpectator(false);
    setLoadError('');
    setLibraryOpen(false);
    setDialog(undefined);
    if (live.current) returnFiles.current = live.current.session.sourceFiles;
    live.current = undefined;
    setBrowser({ mode: 'open', files, key: crypto.randomUUID(), intent });
  }
  function closeBrowser() {
    const previous = returnFiles.current;
    const library = browser?.intent === 'library';
    live.current = undefined;
    returnFiles.current = undefined;
    if (previous && edit?.worldProject) {
      setBrowser({
        mode: 'open',
        files: [...previous],
        key: crypto.randomUUID(),
        intent: 'attach',
      });
    } else {
      setBrowser(undefined);
      if (edit?.worldProject) setNotice('已断开原存档，仍可编辑当前区域并保存工程。');
    }
    if (library) setLibraryOpen(true);
  }
  function openDroppedFiles(transfer: DataTransfer) {
    if (!desktop || busy || pending || selection.checking) return;
    dropTask.current?.abort();
    const task = new AbortController();
    dropTask.current = task;
    void readWorldDrop(transfer, task.signal)
      .then((list) => {
        if (task.signal.aborted) return;
        const single = list[0]!;
        if (
          list.length === 1 &&
          !isWorldFile(single) &&
          !single.webkitRelativePath &&
          !/^level\.dat$/i.test(single.name)
        ) {
          void openWorld(fileInput(single));
        } else openBrowser(list);
      })
      .catch((e) => {
        if (!task.signal.aborted) setLoadError(e instanceof Error ? e.message : String(e));
      });
  }
  const activePacks = useMemo(
    () => resources.layers.filter((l) => l.enabled).map((l) => l.pack),
    [resources.layers],
  );
  const floor = useWorldFloor({
    data: world?.data,
    viewer: viewer.current,
    slice: world?.slice,
    disabled: !!(busy || pending || dialog || overlay || picked.busy || selection.checking),
    session: sessionKey,
    onSlice: (slice) =>
      void run({ action: 'slice', low: slice?.[0] ?? -2147483648, high: slice?.[1] ?? 2147483647 }),
  });
  const floorRef = useRef(floor);
  floorRef.current = floor;
  const host: LiveWorldHost = {
    viewer: viewer.current,
    edit,
    packs: activePacks,
    autoLod,
    setAutoLod,
    canvas: canvas.current,
    intent: browser?.intent ?? 'open',
    blocked: !!(
      running ||
      pending ||
      dialog ||
      selection.checking ||
      picked.busy ||
      savingBeforeClose
    ),
    travel: flying || spectator.active || floor.travel.current,
    navigation,
    locate,
    showMap,
    pinned: floor.pin,
    cut: !!world?.slice,
    startFiles: browser?.files,
    setLoading: setStreaming,
    beforeReplace: mayLeave,
    changeMode: (mode, title, readOnly) =>
      setBrowser((prev) => (prev ? { ...prev, mode, title, readOnly, files: undefined } : prev)),
    install(next, data, entry, continuing, fork = false) {
      const project = data.edit!.worldProject!;
      const reconnecting =
        browser?.intent === 'attach' &&
        edit?.worldProject?.source.sourceId === project.source.sourceId;
      returnFiles.current = undefined;
      if (!fork && edit?.worldProject?.source.sourceId === project.source.sourceId && world) {
        viewer.current?.loadWorld(data, 'rebase');
        setWorld({ ...world, data });
        setBlock(null);
      } else {
        switchWorld(
          { input: { name: project.source.name, bytes: new Uint8Array() }, data },
          true,
          fork ? undefined : project.source.sourceId,
        );
      }
      live.current = next;
      if (!continuing && !reconnecting && viewer.current) {
        floor.travel.current = false;
        setView(frameEntry(viewer.current, next.view, entry));
      }
    },
  };
  async function restoreAt(at: [number, number]) {
    if (!world || !edit?.worldProject || busy || pending) return;
    setBusy(true);
    setLoadError('');
    try {
      const data = await restoreWindow(edit, at);
      viewer.current?.loadWorld(data);
      setWorld({ ...world, data });
      setView('iso');
      setBlock(null);
    } catch (e) {
      setLoadError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const studioBlock = !desktop
    ? connection?.source === 'fixture'
      ? '当前是浏览器预览。请用 pnpm dev 启动 OWF 桌面版。'
      : '桌面引擎尚未连接。请等待启动完成或重新连接。'
    : pending
      ? '请先应用或取消当前修改预览。'
      : selection.checking || picked.busy
        ? '正在检查选区。请等待完成或取消选区操作。'
        : busy
          ? '正在处理当前工程。请等操作完成后重试。'
          : dialog
            ? '请先返回并关闭「' + dialog + '」，再切换工作台。'
            : undefined;
  const mcpFrame = annotation ? picked.frame : undefined;
  const extractionBlock =
    !edit || !world
      ? '请先打开含方块的工程或存档，或用下方示例试用。'
      : overlay
        ? '请先进入可编辑的三维视口，再框选要提取的范围。'
        : !world.data.pages.length
          ? '当前没有可见方块。先放置方块或打开已有建筑，再框选。'
          : annotation && (picked.stale || picked.firstCorner)
            ? '请先完成框选或刷新已变化的选区。'
            : annotation
              ? !mcpFrame || !picked.count
                ? '请先在主视口框选建筑或打点选中目标。'
                : undefined
              : !activeBox
                ? '请先在三维视口按 B 框选要提取的范围。'
                : undefined;
  function openMcp() {
    viewer.current?.setSpectator(false);
    setMcpHub(true);
  }
  function closeMcp() {
    mcpRequest.current++;
    setMcpHub(false);
  }
  function studioFailure(name: string, reason: string) {
    closeMcp();
    setMcpStart(undefined);
    setPlanDirty(false);
    setDialog(undefined);
    setExtracted(undefined);
    setLoadError(name + '未能打开。请重试。' + reason);
  }
  function openStudio(
    name: '浏览完整世界' | '世界规划' | '选址与智能放置' | '导出新结构' | '街区生成图',
    startMcp = false,
  ) {
    const detached = workspace.floating.get('studio-' + name);
    if (detached) {
      detached.focus();
      setNotice(name + '已在独立窗口打开，可通过「窗口」收回。');
      return;
    }
    if (studioBlock) {
      setLoadError(name + '未打开。' + studioBlock);
      return;
    }
    try {
      viewer.current?.cancelBuildStroke();
      viewer.current?.setSpectator(false);
      setLoadError('');
      if (name === '浏览完整世界') {
        if (browser?.mode === '3d' && showMap.current) showMap.current();
        else openBrowser();
      } else {
        setMcpStart(startMcp ? 'planning' : undefined);
        setDialog(name);
      }
    } catch (e) {
      studioFailure(name, String(e));
    }
  }
  function inspectBuilding(src: Snapshot, automatic = false, startMcp = false) {
    sourceBlocks(src);
    setSmart(automatic);
    setMcpStart(startMcp ? 'extraction' : undefined);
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
  async function authorizeMcp(kind: 'planning' | 'extraction' | 'sample') {
    if (studioBlock) throw Error(studioBlock);
    if (kind === 'planning') {
      closeMcp();
      openStudio('世界规划', true);
      return;
    }
    if (kind === 'extraction' && extractionBlock) throw Error(extractionBlock);
    const turn = ++mcpRequest.current;
    const src =
      kind === 'sample'
        ? recognitionSample('shops')
        : mcpFrame
          ? mcpFrame.src
          : activeBox &&
            (await currentSnapshot(
              selection.selected?.spec ??
                selectionStep(undefined, null, activeBox, 'replace', false),
            ));
    if (turn !== mcpRequest.current) return;
    if (!src || !src.cells.some(([, id]) => id > 0))
      throw Error('选区内没有实心方块，请重新框选。');
    inspectBuilding(src, true, true);
    closeMcp();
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
    setMcpStart(undefined);
    setDialog(undefined);
    setExtracted(undefined);
  }
  async function openExtractedCopy(file: File) {
    if (busy || pending || !(await mayLeave())) return;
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
    setAnnotation(false);
    build.start();
  }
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
    setAnnotation(false);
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
      const result = webTerrain.current!.apply(op);
      setWebTerrainSnap(
        op.op === 'brush' && result.pending ? webTerrain.current!.commit() : result,
      );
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
  const terrainCapture = useRef<((stroke: TerrainStrokeEvent) => boolean) | null>(null);
  function strokeIntent(stroke: TerrainStrokeEvent) {
    const anchor =
      terrainSpace.kind === 'object'
        ? activeTerrainDoc.objects.find((o) => o.id === terrainSpace.object_id)?.start
        : undefined;
    return buildBrushTerrainAction(terrainTool, stroke, {
      radius: terrainRadius,
      strength: terrainStrength,
      falloff: terrainFalloff,
      flattenTarget: terrainFlattenTarget,
      space: terrainSpace,
      anchor,
    });
  }
  const terrainFeedback = useRef<
    (s: TerrainStrokeEvent) => Promise<Awaited<ReturnType<typeof terrainFeedbackFor>> | null>
  >(async () => null);
  terrainFeedback.current = async (stroke) => {
    if (!edit || !desktop || busy || activeTerrainPending) return null;
    if (terrainCapture.current) {
      const { terrainIntent, streetIntent } = terrainCapture.current as {
        terrainIntent?: (s: TerrainStrokeEvent) => ReturnType<typeof buildBrushTerrainAction>;
        streetIntent?: (s: TerrainStrokeEvent) => Parameters<typeof streetFeedbackFor>[1] | null;
      };
      if (streetIntent) {
        const request = streetIntent(stroke);
        return request ? streetFeedbackFor(edit.token, request) : null;
      }
      return terrainIntent ? terrainFeedbackFor(edit.token, terrainIntent(stroke)) : null;
    }
    if (planSection !== '地形') return null;
    return terrainFeedbackFor(edit.token, strokeIntent(stroke));
  };
  const terrainStrokeHandler = useRef<(stroke: TerrainStrokeEvent) => void>(() => {});
  terrainStrokeHandler.current = (stroke) => {
    if (!world || activeTerrainPending > 0 || busy) return;
    try {
      if (terrainCapture.current?.(stroke) || planSection !== '地形') return;
      handleTerrainAction(strokeIntent(stroke));
    } catch (reason) {
      setTerrainError(reason instanceof Error ? reason.message : String(reason));
    }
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
  function placeChosen(ref: LibraryVersionRef, asMaster = false) {
    if (stalePlacement || busy || !!pending) return;
    void handlePlaceFromLibrary(ref, placement?.at, asMaster);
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
      specify(undefined);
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
      if (action.action === 'undo' || action.action === 'redo') {
        const what = await history.current.move(action.action, edit, (command) =>
          performEdit({ action: command }),
        );
        if (what) setNotice((action.action === 'undo' ? '已撤销' : '已重做') + ' · ' + what);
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
    const data = await editWorld(
      edit.token,
      action,
      material,
      edit.worldProject && edit.revision === 0 ? drafts.firstWrite : undefined,
    );
    if (data.edit && action.action !== 'undo' && action.action !== 'redo') {
      history.current.recorded(edit, data.edit, action);
      if (data.edit.cursor !== undefined && data.edit.cursor > (edit.cursor ?? 0))
        picked.recordedWorldStep(
          data.edit.cursor,
          action.action === 'terrain' &&
            (action.op.op === 'brush' || action.op.op === 'forestBrush'),
        );
    }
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
    viewer.current?.loadWorld(
      data,
      edit.worldProject ? 'rebase' : !slice,
      workplaneFor(data, range),
    );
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
    if (slice && !edit.worldProject) {
      selection.reset();
      setView('iso');
      setPoses({});
    }
    if (action.action === 'repair') {
      setNotice('已替换 1 格 · Ctrl + Z 撤销');
      const at = action.stroke.min;
      selection.show({ min: at, max: at }, undefined);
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
  async function deliverWorld() {
    if (!edit?.worldProject || busy || pending || exportController.current) return;
    const session = live.current?.session;
    if (!session) {
      setLoadError('导出整张地图需要完整来源，请先关联打开工程时的原存档。');
      return;
    }
    const controller = new AbortController();
    exportController.current = controller;
    setBusy(true);
    setLoadError('');
    describeExport('核对存档版本…');
    try {
      const result = await exportWorldCopy(
        session.sourceFiles,
        edit,
        controller.signal,
        describeExport,
      );
      setWorldCopy(result);
      setSaved(result.path);
      setExported(result.changed);
    } catch (reason) {
      if (controller.signal.aborted) setNotice('已停止导出，工程修改仍保留');
      else setLoadError(String(reason));
    } finally {
      exportController.current = undefined;
      setBusy(false);
      describeExport('');
    }
  }
  async function save(where?: SaveLocation) {
    if (!edit || !world || busy || pending) return;
    if (edit.worldProject && !where && !world.input.projectName) {
      setLoadError('');
      setDialog('保存世界工程');
      return;
    }
    setBusy(true);
    setLoadError('');
    try {
      const folder = where?.folder ?? world.input.projectFolder;
      const name = where?.name ?? world.input.projectName ?? edit.project?.displayName;
      const path = await saveCopy(edit.token, folder, name);
      setSelectionOrigin(undefined);
      if (name) rememberProject(name, path, folder);
      setExported(undefined);
      setDialog(undefined);
      setWorld({
        ...world,
        input: { ...world.input, projectName: name, projectFolder: folder },
        data: { ...world.data, edit: { ...edit, dirty: false } },
      });
      setSaved(path);
    } catch (e) {
      setLoadError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function mayLeave() {
    if (pending) {
      setLoadError('请先应用或取消这次预览');
      return false;
    }
    if (await drafts.flush()) return true;
    setLoadError('无法保留草稿，请重试或先另存工程。');
    return false;
  }
  function newDialog() {
    if (!desktop || busy || pending) return;
    setLoadError('');
    setDialog('新建工程');
  }
  async function startProject(intent: ProjectCreateIntent, folder: string) {
    if (busy || pending || !(await mayLeave())) return;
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
  async function returnHome() {
    if (!busy && (await mayLeave())) switchWorld();
  }
  function switchWorld(next?: LoadedWorld, keepBrowser = false, origin?: string) {
    setSelectionOrigin(origin);
    dropTask.current?.abort();
    returnFiles.current = undefined;
    if (!keepBrowser) {
      setBrowser(undefined);
      live.current = undefined;
    }
    history.current = new EditorHistory();
    focusGroupIds([]);
    setSourceKey(next?.input.draftKey ?? (next?.data.edit ? crypto.randomUUID() : ''));
    setDetailOpen(false);
    viewer.current?.setSpectator(false);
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
    if (busy || pending || !(await mayLeave())) return;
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
    fromLauncher = false,
  ) {
    if (busy || !(await mayLeave())) {
      void Promise.resolve(request).catch(() => {});
      return;
    }
    setBusy(true);
    setLoadError('');
    try {
      const input = await request;
      const original =
        !input.draftKey &&
        !input.projectFolder &&
        !input.projectName &&
        /\.(schem|litematic|nbt|mcstructure|mca)$/i.test(input.name);
      // A pristine source may resume annotation. Independent projects and
      // autosaved revisions always retain their own random draft identity.
      const [data, origin] = await Promise.all([
        loadPreview(input, slice),
        original ? sourceDigest(input.bytes) : undefined,
      ]);
      switchWorld(
        {
          input: data.edit?.project ? { ...input, name: data.edit.project.displayName } : input,
          data,
          slice,
        },
        false,
        origin,
      );
      if (showGraph) setDialog('街区生成图');
      else if (dialog === '新建工程' || dialog === '最近工程') setDialog(undefined);
    } catch (reason) {
      if (fromLauncher) closeBrowser();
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
  function restartViewport() {
    if (viewer.current && !resumeCamera.current) resumeCamera.current = viewer.current.capture();
    setRestarting(true);
    setError(undefined);
    setAttempt((v) => v + 1);
  }
  useEffect(() => {
    const el = canvas.current!;
    let active = true;
    let initializing = true;
    let recovery: number | undefined;
    let restoreFrame: number | undefined;
    function cancelRecovery() {
      window.clearTimeout(recovery);
      if (restoreFrame !== undefined) cancelAnimationFrame(restoreFrame);
      recovery = restoreFrame = undefined;
    }
    const lost = (event: Event) => {
      event.preventDefault();
      if (!active) return;
      cancelRecovery();
      const current = viewer.current;
      if (current) {
        current.cancelGesture();
        current.setSpectator(false);
        resumeCamera.current = current.capture();
      }
      // WebView2 can lose the first device immediately after the handshake
      // without ever delivering a restored event. Prefer native recovery,
      // then allow a single fresh canvas per 30 s, never restart the editor.
      if (current && performance.now() - lastDeviceRetry.current >= 30_000) {
        setError('三维显示已中断，正在尝试恢复。工程和已完成的修改仍保留。');
        recovery = window.setTimeout(() => {
          if (!active || viewer.current !== current || canvas.current !== el) return;
          lastDeviceRetry.current = performance.now();
          restartViewport();
        }, 1200);
      } else {
        setError('三维显示已中断。工程和已完成的修改仍保留，可在这里恢复视口。');
      }
    };
    const restored = () => {
      cancelRecovery();
      // Three restores its device objects in the same event. Rebind our
      // textures and camera on the next frame, without replacing the session.
      restoreFrame = requestAnimationFrame(() => {
        if (!active || !viewer.current) return;
        viewer.current.restore(resumeCamera.current ?? viewer.current.capture());
        resumeCamera.current = undefined;
        markRenderer((n) => n + 1);
        setRestarting(false);
        setError(undefined);
      });
    };
    el.addEventListener('webglcontextrestored', restored);
    el.addEventListener('webglcontextlost', lost);
    async function start() {
      try {
        const result = connection ?? (await connect());
        if (!active) return;
        // Give the native window one painted frame before allocating its
        // first WebGL surface. A hidden or minimised window can suppress rAF.
        if (!attempt && result.source === 'desktop') {
          await new Promise<void>((resolve) => {
            const timeout = window.setTimeout(resolve, 120);
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                window.clearTimeout(timeout);
                resolve();
              }),
            );
          });
          if (!active) return;
        }
        const next = createViewport(el, {
          ...build.events,
          onRendererFallback: (message) => {
            if (active) setRendererWarning(message);
          },
          onPick: choose,
          onBlock: setBlock,
          onSelection: (...args) => selection.events.current.apply(...args),
          onSelectionDrag: (...args) => selection.events.current.drag(...args),
          onFlight: (active) => {
            if (active) floorRef.current.travel.current = true;
            setFlying(active);
          },
          onSpectator: (active, released) => setSpectator({ active, released }),
          onViewChange: setView,
          onCameraChange: (frame) => {
            if (initializing) return;
            navigation.current?.(frame);
            const target = floorRef.current;
            if (!navigation.current || target.pin) target.follow(frame);
            else if (live.current) {
              const [x, , z] = frame.eye,
                [cx, cz] = live.current.view.center;
              if (Math.max(Math.abs(x - cx), Math.abs(z - cz)) < 14) target.follow(frame);
            }
          },
          onContextMenu: (x, y, hit, at) => setContext({ x, y, hit, at }),
          onBuildSlot: (index) => buildRef.current.slot(index),
          onBuildRotate: () => void buildRef.current.rotate(),
          onTerrainError: setTerrainError,
          onSpeed: setSpeed,
          onRotate: (dirs) => compass.current?.rotate(dirs),
          onTerrainStroke: (stroke) => terrainStrokeHandler.current(stroke),
          onTerrainFeedback: (stroke) => terrainFeedback.current(stroke),
        });
        viewer.current = next;
        if (attempt > 0) {
          if (world) next.loadWorld(world.data, false, workplaneFor(world.data, world.slice));
          else next.showParts(hidden, selected);
          if (resumeCamera.current) next.restore(resumeCamera.current);
          next.setSelection(range, selectedSummary ?? null, block ?? undefined);
          next.setSpeed(speed);
          resumeCamera.current = undefined;
        }
        initializing = false;
        setRendererWarning(next.rendererFallback ?? '');
        setConnection(result);
        markRenderer((n) => n + 1);
        setError(undefined);
      } catch (err) {
        console.error(err);
        if (active)
          setError(
            err instanceof Error && err.message.includes('WebGL')
              ? err.message
              : '无法打开三维视口或连接引擎，请重试。',
          );
      } finally {
        if (active) setRestarting(false);
      }
    }
    void start();
    return () => {
      active = false;
      cancelRecovery();
      el.removeEventListener('webglcontextlost', lost);
      el.removeEventListener('webglcontextrestored', restored);
      viewer.current?.dispose();
      viewer.current = null;
    };
  }, [attempt]);
  useEffect(() => {
    viewer.current?.showGrid(grid);
  }, [grid, ready]);
  useEffect(() => {
    viewer.current?.setLod(autoLod);
  }, [autoLod, ready]);
  useEffect(() => {
    viewer.current?.setDisplay(display);
  }, [display, ready]);
  useLayoutEffect(() => {
    viewer.current?.setMode(mode);
  }, [mode, ready]);
  useLayoutEffect(() => {
    viewer.current?.setBoxMode(
      boxing && !terrainMode && !pending && !busy,
      boxing ? selection.mode : 'replace',
    );
  }, [boxing, terrainMode, pending, busy, selection.mode, ready]);
  useLayoutEffect(() => {
    viewer.current?.setTerrainBrush(
      terrainMode && world && !activeTerrainPending && !busy
        ? {
            tool: terrainTool,
            area: planSection !== '地形',
            flattenTarget: terrainFlattenTarget,
            openPath: () => !!(terrainCapture.current as { openPath?: boolean } | null)?.openPath,
            handles: () =>
              (terrainCapture.current as { handles?: [number, number][] } | null)?.handles,
            brushRadius: () =>
              (terrainCapture.current as { brushRadius?: number } | null)?.brushRadius,
            radius: terrainRadius,
            strength: terrainStrength,
            falloff: terrainFalloff,
          }
        : null,
    );
  }, [
    ready,
    terrainMode,
    world,
    activeTerrainPending,
    busy,
    terrainTool,
    terrainFlattenTarget,
    planSection,
    terrainRadius,
    terrainStrength,
    terrainFalloff,
  ]);
  useEffect(() => {
    viewer.current?.showParts(hidden, selected);
  }, [hidden, selected, ready]);

  // A shortcut immediately after the preview appears must see its token and pending
  // state. A passive effect can still be handling the previous frame on slow WebView2.
  useLayoutEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (
        !ready ||
        dialog ||
        mcpHub ||
        saved ||
        context ||
        e.isComposing ||
        e.repeat ||
        e.defaultPrevented
      )
        return;
      if (overlay) {
        if (e.code === 'Escape' && !busy) {
          e.preventDefault();
          closeBrowser();
        }
        return;
      }
      // A native modal can temporarily lose focus when its submit button is disabled.
      if (document.querySelector('dialog:modal')) return;
      // Esc must work while Ctrl/Cmd or Alt is still held by a captured pointer.
      if (e.code === 'Escape' && viewer.current?.cancelGesture()) {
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
          else pasteAt(boxTarget.min);
          return;
        }
        if (e.code === 'KeyS') {
          e.preventDefault();
          void save();
        }
        if (e.code === 'KeyZ' || e.code === 'KeyY') {
          e.preventDefault();
          const redo = e.code === 'KeyY' || e.shiftKey;
          if (redo ? canRedo : canUndo) void run({ action: redo ? 'redo' : 'undo' });
        }
        return;
      }
      if (build.active && /^Digit[1-9]$/.test(e.code)) return;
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
          if (edit && !pending) startSelection('visible');
          break;
        case 'KeyT':
          if (world && !activeTerrainPending) {
            build.stop();
            setBoxing(false);
            setMode('select');
            setAnnotation(false);
            setPlanSection('地形');
            setTerrainMode(!terrainMode || planSection !== '地形');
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
          else if (picked.busy) picked.cancel();
          else if (annotation && picked.firstCorner) picked.cancelCorner();
          else if (edit?.activeGroup) void run({ action: 'group', op: { kind: 'leave' } });
          else if (detailOpen) setDetailOpen(false);
          else if (annotation && picked.count) void picked.clear();
          else if (annotation) tool('select');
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

  const replacement = materials.current
    ? { id: materials.current.id, properties: materials.current.properties }
    : brushes[materials.preset]?.[1];
  const replacementName = materials.name ?? brushes[materials.preset]?.[0] ?? '当前方块';
  function pasteAt(at: XYZ) {
    if (!edit?.clipboard || busy || pending || selection.checking) return;
    if (editCommands.current) editCommands.current.paste(at);
    else
      void run({
        action: 'tool',
        tool: {
          mode: 'paste',
          target: at,
          orientation: { mirror: 'none', rotation: 0, include_air: false },
          empty: false,
        },
      });
  }
  const point = context?.hit?.at;
  const onPicked =
    annotation && !!point && picked.selectedCells.some((at) => at.every((n, i) => n === point[i]));
  const onBox =
    !annotation &&
    !!point &&
    !!activeBox &&
    (selectedSummary
      ? selectedSummary.pageMasks.some(
          ({ page, slots }) =>
            page.every((n, i) => n === Math.floor(point[i]! / 16)) &&
            slots.includes((point[0] & 15) | ((point[2] & 15) << 4) | ((point[1] & 15) << 8)),
        )
      : point.every((n, i) => n >= activeBox.min[i]! && n <= activeBox.max[i]!));
  const menuLocked = busy || !!pending || selection.checking || picked.busy;
  function repair(at: XYZ) {
    if (!edit || busy || pending || !replacement) return;
    void run(
      { action: 'repair', stroke: { min: at, max: at, brush: replacement } },
      materials.current ?? undefined,
    );
  }
  function enterGroup(hit: BlockHit | null) {
    if (!edit || !hit || pending || busy) return;
    const group = groupAt(edit, hit.at);
    if (!group) return;
    void run({ action: 'group', op: { kind: 'enter', id: group.id } });
  }
  function planTool(section: '生态' | '程序化') {
    if (busy || pending || overlay) return;
    setPlanSection(section);
    if (!world) {
      openStudio('世界规划');
      return;
    }
    tool('select');
    setTerrainMode(true);
    if (!sidebar) toggleSidebar();
  }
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
            label="文件"
            items={[
              ...(desktop
                ? [
                    {
                      label: '打开存档目录或压缩包…',
                      run: () => openBrowser(),
                      disabled: busy || !!pending,
                    },
                    {
                      label: '打开工程、结构或区域…',
                      run: () => files.current?.click(),
                      disabled: busy || !!pending,
                    },
                    {
                      label: '新建工程…',
                      shortcut: 'Ctrl+N',
                      run: newDialog,
                      disabled: busy || !!pending,
                    },
                    {
                      label: '最近工程与草稿…',
                      run: () => setDialog('最近工程'),
                      disabled: busy || !!pending,
                    },
                    ...recentProjects().map((r) => ({
                      label: '最近工程 · ' + (r.folder ? r.folder + '/' : '') + r.name,
                      run: () => void openWorld(recentInput(r)),
                      disabled: busy || !!pending,
                    })),
                    {
                      label: '保存工程副本',
                      shortcut: 'Ctrl+S',
                      run: () => void save(),
                      disabled: !edit || busy || !!pending || overlay,
                    },
                    ...(edit?.worldProject
                      ? [
                          {
                            label: '另存世界工程…',
                            run: () => setDialog('保存世界工程'),
                            disabled: busy || !!pending || overlay,
                          },
                          {
                            label: '导出新世界',
                            run: () => void deliverWorld(),
                            disabled: busy || !!pending || overlay,
                          },
                        ]
                      : []),
                    ...(edit?.project
                      ? [
                          {
                            label: '导出新结构…',
                            run: () => openStudio('导出新结构'),
                            disabled: busy || !!pending,
                          },
                        ]
                      : []),
                    ...(world?.input.blueprint ||
                    (world?.data.source === 'bedrock' && !edit?.worldProject)
                      ? [
                          {
                            label: world?.input.blueprint ? '导出蓝图' : '导出结构',
                            run: () => void saveStructure(),
                            disabled: busy || !!pending,
                          },
                        ]
                      : []),
                  ]
                : []),
              { label: '关闭工程', run: returnHome, disabled: !world || busy || !!pending },
            ]}
          />
          <CommandMenu
            label="编辑"
            items={[
              {
                label: '撤销' + (canUndo ? ' · ' + history.current.next('undo') : ''),
                shortcut: 'Ctrl+Z',
                disabled: !canUndo || busy || !!pending || overlay,
                run: () => void run({ action: 'undo' }),
              },
              {
                label: '重做' + (canRedo ? ' · ' + history.current.next('redo') : ''),
                shortcut: 'Ctrl+Y',
                disabled: !canRedo || busy || !!pending || overlay,
                run: () => void run({ action: 'redo' }),
              },
              {
                label: '复制选区',
                shortcut: 'Ctrl+C',
                disabled: !boxTarget || !edit || busy || !!pending || overlay,
                run: () => {
                  if (boxTarget) void run({ action: 'copy', source: boxTarget });
                },
              },
              {
                label: '粘贴到选中位置',
                shortcut: 'Ctrl+V',
                disabled: !boxTarget || !edit?.clipboard || busy || !!pending || overlay,
                run: () => {
                  if (boxTarget) pasteAt(boxTarget.min);
                },
              },
              {
                label: '单选方块',
                shortcut: 'Q',
                disabled: !ready || overlay,
                run: () => tool('select'),
              },
              {
                label: '框选可见面',
                shortcut: 'B',
                disabled: !edit || busy || !!pending || overlay,
                run: () => startSelection('visible'),
              },
              {
                label: '三维框选',
                disabled: !edit || busy || !!pending || overlay,
                run: () => startSelection('volume'),
              },
              {
                label: '按坐标选择范围',
                disabled: !edit || busy || !!pending || overlay,
                run: () => tool('select', true),
              },
              {
                label: '清除选择',
                shortcut: 'Esc',
                run: () => {
                  if (annotation) picked.clear();
                  else clearSelection();
                },
              },
              ...(desktop
                ? [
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
                      label: '选址与智能放置…',
                      run: () => openStudio('选址与智能放置'),
                      disabled: !edit || busy || !!pending,
                    },
                    {
                      label: '街区生成图…',
                      run: () => openStudio('街区生成图'),
                      disabled: busy || !edit || !!pending,
                    },
                  ]
                : []),
              { label: '世界规划…', run: () => openStudio('世界规划') },
              { label: '键盘与鼠标…', run: () => setDialog('视口与按键') },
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
              { label: '视口与按键…', run: () => setDialog('视口与按键') },
              { label: '聚焦所选', shortcut: 'F', run: () => focus(selected), disabled: !canFocus },
              { label: '仅显示所选', run: isolate, disabled: selected === 'scene' },
              { label: '显示全部部件', run: showAll, disabled: !hidden.size },
              {
                label: '旁观飞行',
                shortcut: keyLabel(inputSettings.keys.spectator),
                checked: spectator.active,
                run: () => viewer.current?.setSpectator(!spectator.active),
                disabled: !ready || overlay,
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
              { label: '体素示例 · 石门遗址', run: demo, disabled: !ready || busy },
              ...(desktop
                ? [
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
                      label: '街区示例 · 河湾街区',
                      run: districtExample,
                      disabled: busy || !!pending,
                    },
                    {
                      label: '街区示例 · 河湾镇',
                      run: () =>
                        void openWorld(
                          import('../../../packages/client/src/riverbend').then((m) =>
                            m.riverbendInput(),
                          ),
                        ),
                      disabled: busy || !!pending,
                    },
                  ]
                : []),
              { label: '关于 OpenWorldForge', run: () => setDialog('运行信息') },
            ]}
          />
          <McpShortcut open={openMcp} />
        </nav>
        <span className="doc-title">
          <Layers />
          <span>{browser?.title ?? world?.input.name ?? '松林小屋'}</span>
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
          accept=".mca,.mcstructure,.schem,.nbt,.litematic,.owfedit,.mcworld,.zip"
          aria-label="选择世界文件"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (file && /\.(zip|mcworld)$/i.test(file.name)) openBrowser([file]);
            else if (file) void openWorld(fileInput(file));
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
              ? '打开 Java 或基岩版存档、压缩包、蓝图、结构或工程副本，也可拖入视口'
              : '查看石门遗址 · 本地文件请用桌面版'
          }
          onClick={desktop ? () => openBrowser() : demo}
          disabled={!ready || busy}
        />
        {desktop && (
          <ToolButton
            icon={MapIcon}
            label="浏览完整世界"
            title="打开存档目录、.mcworld 或 ZIP，在主视口编辑"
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
        <div className="mode-group" aria-label="创作工具">
          <ToolButton
            label="选择"
            icon={MousePointer2}
            shortcut="Q"
            active={!build.active && !terrainMode && mode === 'select' && !boxing && !annotation}
            disabled={!ready || overlay}
            onClick={() => tool('select')}
          />
          <ToolButton
            label="建造"
            title={buildHint(inputSettings)}
            icon={Blocks}
            active={build.active}
            disabled={!edit || busy || !!pending || selection.checking || overlay}
            onClick={toggleBuild}
          />
          <ToolButton
            label="地形"
            icon={Mountain}
            active={terrainMode && planSection === '地形'}
            shortcut="T"
            disabled={!world || busy || !!activeTerrainPending || overlay}
            onClick={() => {
              tool('select');
              setPlanSection('地形');
              setTerrainMode(!terrainMode || planSection !== '地形');
              if (!sidebar) toggleSidebar();
            }}
          />
          <ToolButton
            label="生态"
            icon={Trees}
            active={terrainMode && planSection === '生态'}
            disabled={!desktop || busy || !!pending || overlay}
            onClick={() => planTool('生态')}
          />
          <ToolButton
            label="程序化"
            icon={Workflow}
            active={terrainMode && planSection === '程序化'}
            disabled={!desktop || busy || !!pending || overlay}
            onClick={() => planTool('程序化')}
          />
        </div>
        <Separator />
        {edit && !terrainMode && !build.active && (
          <>
            <ToolButton
              label="智能选择"
              icon={ScanLine}
              active={annotation}
              disabled={busy || !!pending || overlay}
              onClick={() => (annotation ? tool('select') : startSelection())}
            />
            <ToolButton
              label="框选"
              icon={BoxSelect}
              active={annotation && picked.mode === 'visible'}
              shortcut="B"
              disabled={!!pending || busy || overlay}
              title="拖框选中当前可见方块，侧栏可切换三维框选"
              onClick={() => startSelection('visible')}
            />
            <ToolButton
              label="坐标框选"
              title="按两个角的坐标框选，包含空气"
              icon={Box}
              compact
              active={boxing}
              disabled={!!pending || busy || overlay}
              onClick={() => tool('select', !boxing)}
            />
          </>
        )}
        {modes.slice(1).map(([id, label, icon, shortcut]) => (
          <ToolButton
            key={id}
            label={label}
            icon={icon}
            compact
            shortcut={shortcut}
            active={mode === id}
            disabled={!ready || overlay}
            onClick={() => tool(id)}
          />
        ))}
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
              title={canUndo ? '撤销 · ' + history.current.next('undo') : '没有可撤销的操作'}
              shortcut="Ctrl+Z"
              compact
              disabled={busy || !!pending || !canUndo}
              onClick={() => void run({ action: 'undo' })}
            />
            <ToolButton
              icon={Redo2}
              label="重做"
              title={canRedo ? '重做 · ' + history.current.next('redo') : '没有可重做的操作'}
              shortcut="Ctrl+Y"
              compact
              disabled={busy || !!pending || !canRedo}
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
            {edit.worldProject && (
              <ToolButton
                icon={FileOutput}
                label="导出新世界"
                disabled={busy || !!pending || overlay}
                onClick={() => void deliverWorld()}
              />
            )}
            {!edit.worldProject && world?.data.source === 'bedrock' && (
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
              clip={floor.clip}
            />
          ) : (
            inspection && <Outliner {...inspection} />
          )
        }
        inspector={
          world ? (
            terrainMode ? (
              <ToolBarHost.Provider
                value={{
                  host: toolHost,
                  locate: locateEditorCell,
                  reveal: () => {
                    if (!sidebar) toggleSidebar();
                  },
                }}
              >
                <TerrainPanel
                  capture={terrainCapture}
                  focusGroups={focusGroupIds}
                  run={run}
                  library={libraryStore.current ?? undefined}
                  data={world.data}
                  box={activeBox ?? undefined}
                  hit={block?.at}
                  initialPage={
                    planSection === '地形'
                      ? 'sculpt'
                      : planSection === '生态'
                        ? 'ecology'
                        : 'procedural'
                  }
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
                  canUndo={edit ? canUndo : webTerrainSnap.undo}
                  canRedo={edit ? canRedo : webTerrainSnap.redo}
                  conflict={edit?.warning ?? undefined}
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
              </ToolBarHost.Provider>
            ) : (
              <BlockPanel
                building={build.active}
                editor={
                  edit && (
                    <>
                      {annotation && (
                        <EditorSelectionPanel
                          selection={picked}
                          hideActions
                          onDetails={() => setDetailOpen(true)}
                        />
                      )}
                      <GroupPanel
                        edit={edit}
                        selection={picked}
                        disabled={busy || !!pending || overlay}
                        run={run}
                      />
                      {edit.worldProject && (
                        <section className="world-recovery">
                          <strong>{live.current ? '原存档已关联' : '工程备份区域'}</strong>
                          <small>
                            {edit.worldProject.changed.length} 格改动 ·{' '}
                            {edit.worldProject.backups.length} 个备份位置
                          </small>
                          <button
                            type="button"
                            disabled={busy || !!pending}
                            onClick={() => openBrowser(undefined, 'sync')}
                          >
                            同步新版存档…
                          </button>
                          {!live.current && (
                            <>
                              <button
                                type="button"
                                disabled={busy || !!pending}
                                onClick={() => openBrowser(undefined, 'attach')}
                              >
                                关联原存档
                              </button>
                              {edit.worldProject.backups.length > 0 && (
                                <select
                                  aria-label="前往备份位置"
                                  value=""
                                  disabled={busy || !!pending}
                                  onChange={(e) => {
                                    const next =
                                      edit.worldProject?.backups[Number(e.currentTarget.value)];
                                    if (next) void restoreAt(next);
                                  }}
                                >
                                  <option disabled value="">
                                    前往备份位置…
                                  </option>
                                  {edit.worldProject.backups.map(([x, z], i) => (
                                    <option key={i} value={i}>
                                      X {x * 16 + 8} · Z {z * 16 + 8}
                                    </option>
                                  ))}
                                </select>
                              )}
                            </>
                          )}
                        </section>
                      )}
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
                        onLocate={(at) => locateEditorCell(at, '保护格')}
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
          data-overlay={overlay}
          data-smart={annotation}
          data-live={!!browser && !overlay}
          data-spectator={spectator.active && !spectator.released}
          data-flight={flying}
          data-box={boxing}
          data-build={build.active}
          onDragOver={(e) => {
            if (
              (desktop && e.dataTransfer.types.includes('Files')) ||
              (edit && e.dataTransfer.types.includes(LIBRARY_DRAG_MIME))
            ) {
              e.preventDefault();
            }
          }}
          onDrop={(e) => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              if (!overlay) openDroppedFiles(e.dataTransfer);
              return;
            }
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
            key={attempt}
            ref={canvas}
            onDoubleClick={(e) => {
              if (!annotation && !build.active && !terrainMode && !boxing)
                enterGroup(viewer.current?.pickBlockAt(e.clientX, e.clientY) ?? null);
            }}
            onPointerDown={(e) => {
              clickEpoch.current++;
              if (e.button !== 2 && !spectator.active) floor.travel.current = false;
              pointerStart.current = e.button === 0 ? [e.clientX, e.clientY] : undefined;
            }}
            onPointerMove={(e) => {
              const start = pointerStart.current;
              if (start && Math.hypot(e.clientX - start[0], e.clientY - start[1]) > 4)
                pointerStart.current = undefined;
            }}
            onPointerCancel={() => {
              pointerStart.current = undefined;
              clickEpoch.current++;
            }}
            onPointerUp={(e) => {
              const start = pointerStart.current;
              pointerStart.current = undefined;
              const v = viewer.current;
              if (
                !start ||
                !live.current ||
                !v ||
                !locate.current ||
                e.button !== 0 ||
                busy ||
                pending ||
                overlay ||
                flying ||
                Math.hypot(e.clientX - start[0], e.clientY - start[1]) > 4 ||
                v.pickBlockAt(e.clientX, e.clientY)
              )
                return;
              const point = v.horizonPointAt(e.clientX, e.clientY);
              if (point) {
                if (floor.pin) {
                  setNotice('当前已固定区域，点击“恢复跟随”后再定位远处');
                  return;
                }
                const startPose = JSON.stringify(v.cameraFrame()),
                  expected = clickEpoch.current,
                  source = live.current.session;
                const x = e.clientX,
                  y = e.clientY;
                setNotice('正在读取目标附近的实际方块…');
                locate.current(point, () => {
                  if (
                    source !== live.current?.session ||
                    expected !== clickEpoch.current ||
                    v !== viewer.current
                  )
                    return;
                  const pose = v.cameraFrame();
                  const initial = JSON.parse(startPose) as typeof pose;
                  if (
                    pose.view !== initial.view ||
                    pose.zoom !== initial.zoom ||
                    [...pose.eye, ...pose.target].some(
                      (n, i) => Math.abs(n - [...initial.eye, ...initial.target][i]!) > 0.0001,
                    )
                  ) {
                    setNotice('机位已变化，请重新点选');
                    return;
                  }
                  const hit = v.pickBlockAt(x, y);
                  if (!hit) {
                    setNotice('这里没有可选方块，请移近或转动视角');
                    return;
                  }
                  if (build.active || terrainMode || boxing) {
                    setNotice('已读到 ' + hit.at.join(', ') + '，请重新按下后落笔');
                    return;
                  }
                  if (annotation) void picked.pick(hit.at, e.altKey);
                  else v.selectAt(x, y);
                  setNotice('已定位 · ' + hit.at.join(', '));
                });
              }
            }}
            tabIndex={0}
            aria-label={world ? '方块世界视口' : '松林小屋三维示例'}
          />
          {browser && (
            <WorldBrowser
              key={browser.key}
              host={host}
              onExtract={inspectBuilding}
              onClose={closeBrowser}
              onFile={(file: File) => void openWorld(fileInput(file), undefined, false, true)}
            />
          )}
          {edit?.worldProject && !overlay && floor.controls}
          {edit && terrainMode && !overlay && !pending && (
            <div ref={setToolHost} className="editor-tool-host" />
          )}
          {edit &&
            !overlay &&
            !pending &&
            !terrainMode &&
            !build.active &&
            (annotation || block || edit.activeGroup) && (
              <ContextBar>
                {annotation ? (
                  <>
                    <SelectionActions selection={picked} />
                    <GroupMotion
                      commands={motion}
                      canvas={canvas.current}
                      viewer={viewer.current}
                      data={edit}
                      selection={picked}
                      blocked={busy || !!pending}
                      run={run}
                    />
                    <button disabled={!picked.count} onClick={() => setDetailOpen(true)}>
                      选区详情
                    </button>
                    <button onClick={() => tool('select')}>返回单选</button>
                  </>
                ) : (
                  <>
                    {block && (
                      <span>
                        {world?.data.palette[block.state]?.id?.replace('minecraft:', '')} ·{' '}
                        {block.at.join(', ')}
                      </span>
                    )}
                    {block && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void materials.sample(block.at)}
                        >
                          取样
                        </button>
                        <button
                          type="button"
                          disabled={busy || !replacement}
                          title={'用' + replacementName + '替换这一格，可撤销'}
                          onClick={() => repair(block.at)}
                        >
                          换成{replacementName}
                        </button>
                      </>
                    )}
                    {inGroup && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          startSelection('single');
                          void picked.selectGroup(inGroup.cells);
                        }}
                      >
                        选中整栋
                      </button>
                    )}
                    {inGroup && !edit.activeGroup && (
                      <button type="button" disabled={busy} onClick={() => enterGroup(block)}>
                        编辑此组
                      </button>
                    )}
                    {edit.activeGroup && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void run({ action: 'group', op: { kind: 'leave' } })}
                      >
                        退出组编辑
                      </button>
                    )}
                    {block && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          startSelection('single');
                          void picked.selectGroup([block.at]);
                        }}
                      >
                        补选方块
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => startSelection('positive')}
                    >
                      打点
                    </button>
                    <button type="button" disabled={busy} onClick={() => startSelection('visible')}>
                      框选
                    </button>
                  </>
                )}
              </ContextBar>
            )}
          {detailOpen && edit && !overlay && (
            <Detachable id="selection-detail" title="选区详情" width={620} height={740}>
              <aside className="editor-detail">
                <header>
                  选区详情<button onClick={() => setDetailOpen(false)}>收起详情</button>
                </header>
                <ArtworkPacks.Provider value={activePacks}>
                  <SelectionDetail selection={picked} />
                </ArtworkPacks.Provider>
              </aside>
            </Detachable>
          )}
          {busy && !streaming && (
            <div className="notice" role="status">
              {exportProgress ? (
                <>
                  {exportProgress}
                  <button onClick={() => exportController.current?.abort()}>停止导出</button>
                </>
              ) : exporting ? (
                '正在核对原始结构并回读导出结果…'
              ) : (
                '正在读取方块并生成网格…'
              )}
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
              action={buildAction}
              onAction={setBuildAction}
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
          {pending > 0 &&
            !(
              terrainMode &&
              planSection === '地形' &&
              (sidebar || workspace.floating.has('inspector'))
            ) && (
              <ConfirmEdit
                count={edit?.instance_preview?.changed ?? pending}
                busy={busy}
                run={run}
                warning={edit?.warning?.startsWith('圈地预览 · ') ? undefined : edit?.warning}
              />
            )}
          {error ? (
            <div className="notice" role="alert">
              <TriangleAlert />
              {error}
              <button disabled={busy || restarting} onClick={restartViewport}>
                {connection ? '恢复三维视口' : '重新连接'}
              </button>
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
                  ? flightHint(inputSettings)
                  : spectator.active
                    ? '鼠标已释放 · ' + keyLabel(inputSettings.keys.release) + ' 返回准星'
                    : annotation
                      ? '在模型上选择 · 右键拖动观察'
                      : terrainMode
                        ? '拖动雕刻 · 每笔可撤销'
                        : boxing
                          ? 'Ctrl 添加 · Alt 减去 · Shift 调整'
                          : mode === 'select'
                            ? '单击选择 · 拖动旋转'
                            : mode === 'pan'
                              ? '拖动平移'
                              : '上下拖动缩放'}
                <Separator />
                {flying ? '松开右键或退出旁观返回工具' : '按住右键飞行'}
                <Separator />
                {flying ? '滚轮调速' : '滚轮缩放'}
              </div>
            </>
          )}
        </section>
      </Workspace>
      <ArtworkPacks.Provider value={activePacks}>
        <Detachable id="library" title="素材库" width={960} height={660} active={libraryOpen}>
          <LibraryDrawer
            open={libraryOpen}
            focusAsset={libraryFocus}
            store={libraryStore.current!}
            thumbs={libraryThumbs.current!}
            onWorldOpen={() => openBrowser(undefined, 'library')}
            canPlace={!!edit && desktop && !stalePlacement}
            placement={
              placement && {
                at: placement.at,
                stale: stalePlacement,
                clear: () => specify(undefined),
              }
            }
            busy={busy || !!pending}
            onClose={() => setLibraryOpen(false)}
            onPlace={(ref) => placeChosen(ref)}
            onMaster={(ref) => placeChosen(ref, true)}
            onNotice={setNotice}
          />
        </Detachable>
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
        <McpShortcut open={openMcp} footer />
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
        {(drafts.status || drafts.error) && (
          <button
            className="draft-status"
            title={drafts.error || drafts.status}
            onClick={() => setDialog('最近工程')}
          >
            {drafts.error ? '草稿未保存 · 重试' : drafts.status}
          </button>
        )}
        {workspace.unsaved && (
          <span className="layout-warning" role="alert">
            布局仅本次有效
          </span>
        )}
        <span role="status" data-source={connection?.source}>
          <em className={error ? 'bad' : ready ? 'ok' : ''} />
          {restarting
            ? '正在恢复三维视口'
            : error
              ? connection
                ? '三维视口已中断'
                : '启动失败'
              : !connection
                ? '正在连接'
                : connection.source === 'desktop'
                  ? 'Rust 引擎已连接'
                  : '浏览器模拟数据'}
        </span>
        {ready && connection && (
          <>
            <Separator />
            <span
              title={rendererWarning || undefined}
              className={rendererWarning ? 'layout-warning' : undefined}
            >
              {rendererWarning ? 'WebGL 2 · 抗锯齿已关闭' : 'WebGL 2'}
            </span>
            <Separator />
            <span>v{connection.info.engineVersion}</span>
          </>
        )}
      </footer>
      {saved && (
        <Dialog
          title={
            worldCopy
              ? '新世界已导出'
              : exported === undefined
                ? '工程副本已保存'
                : world?.input.blueprint || edit?.project?.platform === 'java'
                  ? 'Java 蓝图已导出'
                  : '基岩版结构已导出'
          }
          onClose={() => {
            setSaved('');
            setWorldCopy(undefined);
            setLibraryNote('');
          }}
        >
          {worldCopy ? (
            <p>
              {worldCopy.bedrock ? '基岩版 .mcworld' : 'Java 存档目录'} · 已复制 {worldCopy.files}{' '}
              个文件，回读核对 {worldCopy.changed} 格修改。原存档保持不变。
            </p>
          ) : exported === undefined ? (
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
      {context && !dialog && !overlay && (
        <ViewportMenu
          {...context}
          onClose={() => setContext(undefined)}
          items={[
            ...(edit && context.hit
              ? [
                  ...(onPicked
                    ? [
                        {
                          label: '移动选区',
                          disabled: menuLocked || !motion.current?.eligible,
                          run: () => motion.current?.start('move'),
                        },
                        {
                          label: '复制到…',
                          disabled: menuLocked || !motion.current?.eligible,
                          run: () => motion.current?.start('copy'),
                        },
                        { label: '选区详情', disabled: menuLocked, run: () => setDetailOpen(true) },
                        {
                          label: '加入素材库',
                          disabled: menuLocked || !picked.canSave,
                          run: () => void picked.save(),
                        },
                      ]
                    : onBox && activeBox
                      ? [
                          {
                            label: '复制选区',
                            disabled: menuLocked,
                            run: () => void run({ action: 'copy', source: activeBox }),
                          },
                          {
                            label: '提取当前选区…',
                            disabled: menuLocked,
                            run: () => void extractActive(),
                          },
                        ]
                      : []),
                  ...(onPicked || onBox
                    ? []
                    : [
                        {
                          label: '加入选区',
                          disabled: menuLocked,
                          run: () => {
                            const at = context.hit!.at;
                            if (annotation) void picked.add(at);
                            else {
                              tool('select', true);
                              selection.apply(
                                { min: at, max: at },
                                activeBox ? 'add' : 'replace',
                                context.hit!,
                              );
                            }
                          },
                        },
                      ]),
                  {
                    label: '选择方块',
                    run: () => {
                      tool('select');
                      selection.show(
                        { min: context.hit!.at, max: context.hit!.at },
                        undefined,
                        context.hit!,
                      );
                      setBlock(context.hit);
                    },
                  },
                  {
                    label: '取样方块',
                    disabled: busy || !!pending,
                    run: () => void materials.sample(context.hit!.at),
                  },
                  {
                    label: '换成' + replacementName,
                    disabled: busy || !!pending || !replacement,
                    run: () => repair(context.hit!.at),
                  },
                  {
                    label: '智能选择建筑',
                    disabled: busy || !!pending,
                    run: () => {
                      startSelection('building');
                      void picked.pick(context.hit!.at, false, 'building');
                    },
                  },
                  ...(groupAt(edit, context.hit.at)
                    ? [
                        {
                          label: '选中整栋',
                          disabled: busy || !!pending,
                          run: () => {
                            const pickedGroup = groupAt(edit, context.hit!.at);
                            if (pickedGroup) {
                              startSelection('single');
                              void picked.selectGroup(pickedGroup.cells);
                            }
                          },
                        },
                        { label: '编辑此组', run: () => enterGroup(context.hit) },
                      ]
                    : []),
                ]
              : []),
            ...(edit && context.at && !context.hit
              ? [
                  {
                    label: '粘贴到这里',
                    disabled: menuLocked || !edit.clipboard,
                    run: () => pasteAt(context.at!),
                  },
                  {
                    label: '从素材库放到这里…',
                    disabled: menuLocked || !desktop,
                    run: () => {
                      specify({ at: context.at!, token: edit.token, revision: edit.revision });
                      setLibraryOpen(true);
                    },
                  },
                ]
              : []),
            ...(!context.hit
              ? slots.map((n) => ({
                  label: (poses[n] ? '覆盖机位 ' : '记录机位 ') + n,
                  run: () => bookmark(n, true),
                }))
              : []),
            {
              label: spectator.active ? '退出旁观' : '进入旁观',
              run: () => viewer.current?.setSpectator(!spectator.active),
            },
            { label: '复位视角', run: () => orient('iso') },
            { label: '视口与按键…', run: () => setDialog('视口与按键') },
          ]}
        />
      )}
      {mcpHub && (
        <StudioBoundary
          onFailure={(text) => {
            closeMcp();
            setLoadError('MCP 连接面板未打开。' + text);
          }}
        >
          <McpHub
            close={closeMcp}
            blocked={studioBlock}
            extraction={extractionBlock}
            description={
              mcpFrame
                ? '授权当前观察范围（含选区周边） ' +
                  mcpFrame.bounds.map((p) => p.join(', ')).join(' 至 ')
                : activeBox
                  ? '当前选区 ' + activeBox.min.join(', ') + ' 至 ' + activeBox.max.join(', ')
                  : undefined
            }
            authorize={authorizeMcp}
            choose={
              edit && world?.data.pages.length && !overlay
                ? () => {
                    closeMcp();
                    startSelection('visible');
                  }
                : undefined
            }
            workspace={
              dialog &&
              workspace.floating.get(
                'studio-' + (dialog === '单栋提取' ? '智能识别工作台' : dialog),
              )
            }
          />
        </StudioBoundary>
      )}
      {dialog === '单栋提取' && extracted ? (
        <StudioBoundary
          key="extraction"
          onFailure={(text) => studioFailure('智能识别工作台', text)}
        >
          <ArtworkPacks.Provider value={activePacks}>
            <ExtractionStudio
              src={extracted}
              startMcp={mcpStart === 'extraction'}
              library={libraryStore.current ?? undefined}
              smart={smart}
              onClose={closeExtraction}
              onOpen={openExtractedCopy}
              onStore={async (name, bytes) => {
                if (!libraryStore.current) throw new Error('素材库不可用');
                await libraryStore.current.addAsset({ name, bytes, tags: ['建筑提取'] });
              }}
            />
          </ArtworkPacks.Provider>
        </StudioBoundary>
      ) : dialog === '世界规划' ? (
        <StudioBoundary key="planning" onFailure={(text) => studioFailure('世界规划', text)}>
          <ArtworkPacks.Provider value={activePacks}>
            <WorldPlanStudio
              startMcp={mcpStart === 'planning'}
              library={libraryStore.current ?? undefined}
              onClose={() => {
                setMcpStart(undefined);
                setPlanDirty(false);
                setDialog(undefined);
              }}
              onCopy={openPlanCopy}
              onDirty={setPlanDirty}
            />
          </ArtworkPacks.Provider>
        </StudioBoundary>
      ) : dialog === '保存世界工程' && edit?.worldProject && world ? (
        <ProjectSave
          input={world.input}
          source={edit.worldProject.source.name}
          busy={busy}
          error={loadError}
          onSave={(where) => void save(where)}
          onClose={() => setDialog(undefined)}
        />
      ) : dialog === '视口与按键' ? (
        <InputSettingsDialog onClose={() => setDialog(undefined)} />
      ) : dialog === '最近工程' ? (
        <Dialog title="最近工程与草稿" onClose={() => setDialog(undefined)}>
          <RecentDrafts
            drafts={drafts}
            onOpen={(input) => openWorld(input)}
            disabled={busy || !!pending}
          />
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
                {rendererWarning && <p>{rendererWarning}</p>}
              </>
            )}
          </Dialog>
        )
      )}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
