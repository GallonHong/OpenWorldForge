import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { FolderOpen, FileArchive, Map as MapIcon } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import { blockColor } from '@owf/viewport';
import {
  DesktopWorld,
  tileBudget,
  type BrowserView,
  type BrowserTile,
} from '../../../../packages/client/src/world-browser/desktop';
import { java112Release } from '../../../../packages/client/src/world-browser/java-legacy';
import { checkAutoScope, useWorldExtraction } from './WorldExtraction';
import { inspectDistrict } from '../../../../packages/client/src/world-browser/district';
import { suggestRoof } from '../../../../packages/client/src/world-browser/roof-scope';
import {
  expandScope,
  inspectColumns,
} from '../../../../packages/client/src/world-browser/preflight';
import { sourceLimits, type WorldExtraction } from '../../../../packages/client/src/world-browser';
import { WorldBrowserWorkbench } from './WorldBrowserWorkbench';
import { WorldScene } from './WorldScene';
import { type LiveWorldHost, editWindow, windowIdentity } from './live';
import { WorldSyncPanel } from './WorldSyncPanel';
import {
  compareVersions,
  applyComparison,
  cancelComparison,
  type ComparedWorld,
  type VersionChoice,
} from '../../../../packages/client/src/world-browser/sync';
import { needsWindow } from './scene-navigation';
import { HorizonControls, useWorldHorizon } from './WorldHorizon';
import { useSurfaceSurvey } from './SurfaceSurvey';
import type { MapEntry } from './WorldBrowserWorkbench';
import { legend, clamp, type MapTile } from './overview';

type Mode = 'map' | '3d';
type Loaded = { session: DesktopWorld; view: BrowserView; mode: Mode; entry?: MapEntry };
const raster = new WeakMap<BrowserTile, MapTile>();
function mapTile(tile: BrowserTile) {
  const saved = raster.get(tile);
  if (saved) return saved;
  const colors = tile.blocks.map((id) =>
    id === 'minecraft:air'
      ? ''
      : /^minecraft:(flowing_)?water$/.test(id)
        ? legend.water[1]
        : '#' + blockColor(id).toString(16).padStart(6, '0'),
  );
  const result = { ...tile, colors };
  raster.set(tile, result);
  return result;
}

function BrowserStats({ session }: { session: DesktopWorld }) {
  const stats = session.stats();
  const warnings = session.source.warnings.join(' · ');
  return (
    <div className="wb-stats wb-row" data-world-stats={JSON.stringify(stats)}>
      <span>
        地图缓存 {stats.tiles} / {tileBudget} 块 · 峰值 {stats.tilePeak} · 回收{' '}
        {stats.tileEvictions}
      </span>
      {session.source.descriptor.platform === 'java' ? (
        <span>
          区域表 {stats.headers} / {sourceLimits.headers} · 记录 {stats.records} /{' '}
          {sourceLimits.records} · {(stats.bytes / 1048576).toFixed(2)} / 16 MiB
        </span>
      ) : (
        <span>基岩索引约 {(stats.indexBytes / 1048576).toFixed(2)} MiB</span>
      )}
      {warnings && (
        <span className="wb-warning" title={warnings}>
          {warnings}
        </span>
      )}
    </div>
  );
}

export function WorldBrowser({
  onClose,
  onExtract,
  host,
}: {
  onClose: () => void;
  onExtract?: (payload: WorldExtraction) => void;
  host?: LiveWorldHost;
}) {
  const folder = useRef<HTMLInputElement>(null),
    archive = useRef<HTMLInputElement>(null);
  const active = useRef<DesktopWorld | null>(null);
  const pending = useRef<AbortController | null>(null);
  const [loaded, setLoaded] = useState<Loaded>();
  const [comparison, showComparison] = useState<ComparedWorld>();
  const staged = useRef<ComparedWorld | undefined>(undefined);
  const history = useRef<{ at: [number, number]; mode: Mode }[]>([]);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const tiles = useMemo(() => loaded?.view.tiles.map(mapTile) ?? [], [loaded?.view]);
  const [readOnly, setReadOnly] = useState(!host);
  const editMode = host && !readOnly;
  const activeEdit = editMode && loaded?.mode === '3d';
  const matching =
    host?.edit?.worldProject?.source.sourceId === loaded?.session.source.descriptor.sourceId;
  const survey = useSurfaceSurvey(loaded?.session, loaded?.view.center, !!progress, {
    changed: matching ? host?.edit?.worldProject?.changed : undefined,
    revision: matching ? host?.edit?.revision : undefined,
    packs: host?.packs,
  });
  const horizon = useWorldHorizon(
    host?.viewer,
    loaded?.view,
    survey?.atlas,
    !!activeEdit && !host?.cut,
    host,
  );
  const opening = useRef(false);
  const lastMiss = useRef('');
  const firstFiles = useRef(host?.startFiles);
  useEffect(() => {
    if (firstFiles.current?.length) void load(firstFiles.current);
  }, []);
  useEffect(() => {
    if (!host || !loaded || loaded.mode !== '3d') return;
    const showMap = host.showMap;
    showMap.current = () => {
      if (host.blocked || opening.current) return;
      cancel();
      setError('');
      setLoaded({ ...loaded, mode: 'map' });
      host.changeMode('map', loaded.session.source.descriptor.displayName, readOnly);
    };
    return () => {
      showMap.current = undefined;
    };
  }, [host, loaded, readOnly]);
  useEffect(() => {
    if (!host || !activeEdit || !loaded) return;
    const navigation = host.navigation;
    const locate = host.locate;
    locate.current = ([x, , z], retry) => {
      if (pending.current || host.blocked || opening.current) return;
      void load(null, x, z, '3d', undefined, { retry });
    };
    navigation.current = (frame) => {
      if (pending.current || host.blocked || host.pinned || opening.current) return;
      const [px, , pz] = frame.view === 'perspective' && host.travel ? frame.eye : frame.target;
      const point: [number, number] = [clamp(px), clamp(pz)];
      const key = point.map((n) => Math.floor(n / 16)).join(',');
      if (!needsWindow(point, loaded.view.center)) {
        lastMiss.current = '';
        return;
      }
      if (key !== lastMiss.current) void load(null, ...point, '3d', undefined, {});
    };
    return () => {
      navigation.current = undefined;
      locate.current = undefined;
    };
  }, [host, loaded, activeEdit]);
  useEffect(() => {
    if (activeEdit) horizon.refresh();
  }, [host?.edit?.token, activeEdit]);
  useEffect(
    () => () => {
      pending.current?.abort();
      if (staged.current) void cancelComparison(staged.current).catch(() => {});
      active.current?.close();
    },
    [],
  );
  function cancel() {
    if (opening.current) return;
    pending.current?.abort();
    pending.current = null;
    setProgress('');
  }
  function exit() {
    if (opening.current || host?.blocked) return;
    cancel();
    active.current?.close();
    active.current = null;
    onClose();
  }
  async function finishComparison(choices: VersionChoice[]) {
    if (!comparison || !host || opening.current || host.blocked) return;
    const controller = new AbortController();
    pending.current = controller;
    opening.current = true;
    host.setLoading(true);
    const { session, view } = comparison;
    setProgress('检查已处理的冲突并生成独立工程…');
    try {
      if (!(await host.beforeReplace())) throw Error('请先保存旧工程或重试保留草稿。');
      controller.signal.throwIfAborted();
      const data = await applyComparison(comparison, choices, controller.signal);
      staged.current = undefined;
      host.install({ session, view }, data, undefined, false, true);
      setLoaded({ session, view, mode: '3d' });
      showComparison(undefined);
      setError('');
      host.changeMode('3d', session.source.descriptor.displayName);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      pending.current = null;
      opening.current = false;
      host.setLoading(false);
      setProgress('');
    }
  }
  async function load(
    files: File[] | null,
    x = 0,
    z = 0,
    mode: Mode = 'map',
    entry?: MapEntry,
    nav?: { meshY?: number; retry?: () => void },
    returning = false,
  ) {
    if (opening.current || host?.blocked) return;
    cancel();
    const controller = new AbortController();
    const signal = controller.signal;
    pending.current = controller;
    setError('');
    let opened: DesktopWorld | undefined;
    try {
      if (files) {
        opened = await DesktopWorld.open(files, signal, (text) => {
          if (!signal.aborted) setProgress(text);
        });
        signal.throwIfAborted();
        [x, z] = opened.source.spawn.map(clamp) as [number, number];
        if (host?.intent === 'sync' && host.edit?.worldProject) {
          const job = await compareVersions(
            opened,
            windowIdentity(opened),
            host.edit,
            signal,
            setProgress,
          );
          signal.throwIfAborted();
          active.current = opened;
          opened = undefined;
          staged.current = job;
          showComparison(job);
          return;
        }
        if (host?.intent === 'attach' && host.edit?.worldProject) {
          const p = host.edit.worldProject;
          if (opened.source.descriptor.sourceId !== p.source.sourceId)
            throw Error(
              '原存档已变化，当前工程已保留。请重新选择原版本，或返回工程后选择“同步新版存档”。',
            );
          [x, z] = p.center.map((n) => n * 16 + 8) as [number, number];
          mode = '3d';
        }
      }
      const session = opened ?? active.current;
      if (!session) throw new Error('请选择一个世界目录或世界归档');
      setProgress(`读取 X ${x} · Z ${z} 附近的 3 × 3 区块…`);
      const view = await session.jump(
        x,
        z,
        mode === '3d' && !editMode,
        signal,
        editMode ? undefined : nav?.meshY,
        !!nav && !editMode,
      );
      signal.throwIfAborted();
      if (opened) {
        active.current = opened;
        opened = undefined;
      }
      const tile = view.tiles.find(
        (t) => t.chunkX === Math.floor(x / 16) && t.chunkZ === Math.floor(z / 16),
      );
      if (mode === '3d' && editMode) {
        if (
          !view.tiles.some(
            (t) =>
              t.status === 'loaded' &&
              Math.abs(t.chunkX - Math.floor(x / 16)) <= 1 &&
              Math.abs(t.chunkZ - Math.floor(z / 16)) <= 1,
          )
        ) {
          throw Error(tile?.diagnostic ?? '此处尚无可编辑区块，请在地图选择已生成的区域');
        }
        opening.current = true;
        host.setLoading(true);
        setProgress('正在载入附近的可编辑方块…');
        try {
          if (
            host.edit?.worldProject?.source.sourceId !== session.source.descriptor.sourceId &&
            !(await host.beforeReplace())
          ) {
            throw Error('无法保留当前工程，已取消切换。请先保存工程或重试草稿。');
          }
          signal.throwIfAborted();
          const data = await editWindow(host.edit, { session, view });
          signal.throwIfAborted();
          host.install({ session, view }, data, entry, !!nav);
          if (nav?.retry) requestAnimationFrame(nav.retry);
          lastMiss.current = '';
        } finally {
          opening.current = false;
          host.setLoading(false);
        }
      } else if (mode === '3d' && !view.preview) {
        setError(
          view.meshError ??
            tile?.diagnostic ??
            (tile?.status === 'ungenerated'
              ? '该处尚未生成区块，请从地图选择其他位置'
              : '当前范围没有可显示的方块'),
        );
        if (nav) return;
        mode = 'map';
      } else if (tile?.diagnostic) setError(tile.diagnostic);
      if (returning) history.current.pop();
      else if (
        loaded &&
        !nav &&
        !files &&
        (loaded.view.center[0] !== x || loaded.view.center[1] !== z)
      ) {
        history.current.push({ at: loaded.view.center, mode: loaded.mode });
        if (history.current.length > 32) history.current.shift();
      }
      setLoaded({ session, view, mode, entry });
      host?.changeMode(mode, session.source.descriptor.displayName, readOnly);
    } catch (e) {
      opened?.close();
      if (nav) lastMiss.current = [x, z].map((n) => Math.floor(n / 16)).join(',');
      if (!signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setProgress('');
      }
    }
  }
  function choose(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.currentTarget.files ?? []);
    e.currentTarget.value = '';
    if (files.length) void load(files);
  }
  async function probe<T>(message: string, run: (signal: AbortSignal) => Promise<T>) {
    if (!loaded || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setError('');
    setProgress(message);
    try {
      const result = await run(controller.signal);
      controller.signal.throwIfAborted();
      if (active.current !== loaded.session || pending.current !== controller) return;
      return result;
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setProgress('');
      }
    }
  }
  const extraction = useWorldExtraction(
    loaded?.view,
    !!progress,
    async (selection, saved, confirm, blindReference) => {
      if (!loaded || !onExtract) return;
      cancel();
      const controller = new AbortController();
      pending.current = controller;
      const { signal } = controller;
      setError('');
      setProgress('核验原始窗口并补读选区所需区块…');
      try {
        const { session } = loaded;
        let view = loaded.view;
        if (saved) {
          await session.verifyBookmark(saved, signal);
          view = await session.jump(...saved.center, false, signal);
          setLoaded({ session, view, mode: 'map' });
        }
        const result = await session.extract(
          view,
          selection,
          signal,
          saved?.fingerprint ?? confirm,
        );
        signal.throwIfAborted();
        if (confirm) {
          const payload = blindReference ? { ...result, blindReference } : result;
          onExtract(payload);
        }
        return result;
      } catch (e) {
        if (!signal.aborted) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (pending.current === controller) {
          pending.current = null;
          setProgress('');
        }
      }
    },
    loaded
      ? {
          map: loaded.mode === 'map',
          bedrock: loaded.session.source.descriptor.platform !== 'java',
          java112: !!java112Release(loaded.session.source.dataVersion),
          auto: (scope) =>
            probe('正在检查框选中心的建筑并沿触边方向补读…', (signal) =>
              checkAutoScope(loaded.session, loaded.view, scope, signal, () =>
                setProgress('正在核验原始窗口与最终选区…'),
              ),
            ),
          district: (selection) =>
            probe('正在准备街区分析…', (signal) =>
              inspectDistrict(loaded.session, loaded.view, selection, signal, (text) => {
                if (!signal.aborted && pending.current?.signal === signal) setProgress(text);
              }),
            ),
          expand: (scope, item) =>
            probe('沿截断方向补读方块并核对边界…', (signal) =>
              expandScope(loaded.session, loaded.view, scope, item, signal),
            ),
          locate: (point) =>
            probe('沿屋面检查相邻区块和周边街面…', (signal) =>
              suggestRoof(loaded.session, point, signal, loaded.view.tiles),
            ),
          inspect: (selection) =>
            probe('只读检查建筑边界与不可迁移方块…', async (signal) => {
              const data = await loaded.session.observe(loaded.view, selection, signal);
              return inspectColumns(data, selection, signal, loaded.view);
            }),
        }
      : undefined,
  );
  if (comparison)
    return (
      <WorldSyncPanel
        job={comparison}
        busy={!!progress}
        error={error}
        onApply={(answers) => void finishComparison(answers)}
        onClose={exit}
      />
    );
  if (!loaded)
    return (
      <section className="wb-host wb-start" aria-label="打开完整世界">
        <div className="wb-intro">
          <MapIcon size={32} aria-hidden="true" />
          <h2>
            {host?.intent === 'sync'
              ? '选择新版存档'
              : host?.intent === 'attach'
                ? '重新关联原存档'
                : '打开世界'}
          </h2>
          {host?.intent === 'sync' && (
            <p>对照原版、工程修改和新版存档。处理完冲突后生成独立工程，旧工程与原始文件保留。</p>
          )}
          <p>
            选择含 level.dat 的 Java 或基岩存档目录，也可直接打开 .zip 或 .mcworld。
            请先关闭游戏，避免读取到正在写入的区块。
          </p>
          <p>
            支持直接浏览 Java 1.12.x 正式版的数字 ID 区块。单个 .mca
            可从「打开世界」预览。要核对区块与文件名中的区域坐标，请选择完整目录。
          </p>
          <div className="wb-row">
            <input
              type="file"
              data-world-folder=""
              hidden
              multiple
              ref={(node) => {
                folder.current = node;
                node?.setAttribute('webkitdirectory', '');
              }}
              onChange={choose}
            />
            <input
              type="file"
              data-mcworld=""
              hidden
              accept=".mcworld,.zip"
              ref={archive}
              onChange={choose}
            />
            <ToolButton
              icon={FolderOpen}
              label="选择世界目录"
              disabled={!!progress}
              onClick={() => folder.current?.click()}
            />
            <ToolButton
              icon={FileArchive}
              label="打开 .mcworld 或 .zip"
              disabled={!!progress}
              onClick={() => archive.current?.click()}
            />
            <button type="button" onClick={progress ? cancel : exit}>
              {progress ? '取消加载' : '返回'}
            </button>
          </div>
          {host?.intent === 'open' && (
            <label className="wb-readonly-choice">
              <input
                type="checkbox"
                checked={readOnly}
                onChange={(e) => setReadOnly(e.target.checked)}
                disabled={!!progress}
              />{' '}
              仅浏览和提取，保留当前工程
            </label>
          )}
          <p className="wb-limit">
            读取主世界，原存档保持不变。ZIP 按区域读取，基岩数据库支持分段读取至 256 MiB。
          </p>
          {progress && (
            <div className="wb-progress" role="status">
              {progress}
            </div>
          )}
          {error && (
            <div className="wb-error" role="alert">
              {error}
            </div>
          )}
        </div>
      </section>
    );
  const { session, mode, view } = loaded;
  const { descriptor, regions, dimensions, spawn } = session.source;
  const restricted = view.tiles.filter(
    (t) =>
      t.status === 'loaded' &&
      t.diagnostic &&
      Math.abs(t.chunkX - Math.floor(view.center[0] / 16)) <= 1 &&
      Math.abs(t.chunkZ - Math.floor(view.center[1] / 16)) <= 1,
  );
  return (
    <div className={activeEdit ? 'wb-host wb-editing' : 'wb-host'}>
      <div className="wb-content">
        {mode === '3d' && !activeEdit && (
          <WorldScene
            view={view}
            atlas={survey?.atlas}
            atlasCount={survey?.done}
            entry={loaded.entry}
            onNavigate={(x, z, meshY) => void load(null, x, z, '3d', undefined, { meshY })}
            onMap={(x, z) => void load(null, x, z, 'map')}
            busy={!!progress}
            extraction={onExtract ? extraction : undefined}
          />
        )}
        <WorldBrowserWorkbench
          editable={!!editMode}
          survey={survey}
          onBack={
            history.current.length
              ? () => {
                  const last = history.current.at(-1);
                  if (last) void load(null, ...last.at, last.mode, undefined, undefined, true);
                }
              : undefined
          }
          extraction={onExtract && !activeEdit ? extraction : undefined}
          source={descriptor}
          regions={regions}
          dimensions={dimensions}
          spawn={spawn}
          center={view.center}
          tiles={tiles}
          mode={mode}
          busy={!!progress}
          progress={progress}
          error={
            error ||
            (restricted.length
              ? `附近 ${restricted.length} 个区块仅限浏览 · ${restricted[0]!.diagnostic}`
              : '')
          }
          onCancel={cancel}
          onClose={exit}
          onJump={(x, z, next, entry) => void load(null, x, z, next, entry)}
          onMode={(next) => {
            if (next === 'map') {
              if (host?.showMap.current) {
                host.showMap.current();
                return;
              }
              if (host?.blocked || opening.current) return;
              cancel();
              setError('');
              setLoaded({ ...loaded, mode: 'map' });
              host?.changeMode('map', descriptor.displayName);
            } else if (mode !== '3d') void load(null, ...view.center, '3d');
          }}
        />
        {activeEdit && (
          <details className="world-lod-panel">
            <summary>远景与视距</summary>
            <HorizonControls horizon={horizon} />
          </details>
        )}
      </div>
      {!activeEdit && <BrowserStats session={session} />}
    </div>
  );
}
