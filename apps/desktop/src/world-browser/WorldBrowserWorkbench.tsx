import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  BookmarkPlus,
  Box,
  Compass,
  Building2,
  Home,
  LocateFixed,
  LockKeyhole,
  Map as MapIcon,
  Minus,
  Plus,
  RefreshCw,
  Square,
  X,
} from 'lucide-react';
import { ToolButton } from '@owf/ui';
import { anchoredCenter } from '../../../../packages/client/src/world-browser/surface-atlas';
import { SurveyBar, type SurveyControls } from './SurfaceSurvey';
import {
  chunkKey,
  type WorldBookmark,
  type WorldSourceDescriptor,
} from '../../../../packages/client/src/world-browser';
import {
  boundary,
  clamp,
  drawOverview,
  legend,
  readPoint,
  type MapTile,
  type Pair,
} from './overview';
import type { ExtractionControls } from './WorldExtraction';
import './world-browser.css';

export type { MapTile } from './overview';
type Mode = 'map' | '3d';
export type MapEntry = { x: number; z: number; scale: number; u: number; v: number };
export interface WorldBrowserWorkbenchProps {
  editable?: boolean;
  survey?: SurveyControls;
  source: WorldSourceDescriptor;
  extraction?: ExtractionControls;
  regions: readonly Pair[];
  dimensions: readonly string[];
  spawn: Pair;
  center: Pair;
  mapScale?: number;
  tiles: readonly MapTile[];
  mode: Mode;
  busy: boolean;
  error?: string;
  progress?: string;
  onJump: (x: number, z: number, mode: Mode, entry?: MapEntry) => void;
  onMode: (mode: Mode) => void;
  cityView?: { wide: boolean; run: () => void; enabled: boolean };
  onBack?: () => void;
  onCancel: () => void;
  onClose: () => void;
}
const names: Record<string, string> = { overworld: '主世界', nether: '下界', end: '末地' };
const platforms = { java: 'Java', bedrock_dir: '基岩版目录', mcworld: '基岩版 .mcworld' };
const coordinate = (v: string) =>
  /^-?\d+$/.test(v.trim()) && Math.abs(Number(v)) <= boundary ? Number(v) || 0 : NaN;

function Coordinates({ center, onJump }: Pick<WorldBrowserWorkbenchProps, 'center' | 'onJump'>) {
  const [x, setX] = useState(String(center[0])),
    [z, setZ] = useState(String(center[1]));
  const validX = Number.isFinite(coordinate(x)),
    validZ = Number.isFinite(coordinate(z));
  const composing = useRef(false);
  function jump(mode: Mode) {
    if (validX && validZ && !composing.current) onJump(coordinate(x), coordinate(z), mode);
  }
  return (
    <>
      <form
        className="wb-coords"
        onSubmit={(e) => {
          e.preventDefault();
          jump('3d');
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
      >
        <label>
          X
          <input
            inputMode="numeric"
            aria-label="世界 X"
            value={x}
            aria-invalid={!validX}
            onChange={(e) => setX(e.target.value)}
          />
        </label>
        <label>
          Z
          <input
            inputMode="numeric"
            aria-label="世界 Z"
            value={z}
            aria-invalid={!validZ}
            onChange={(e) => setZ(e.target.value)}
          />
        </label>
        <ToolButton
          label="定位"
          icon={LocateFixed}
          disabled={!validX || !validZ}
          onClick={() => jump('map')}
        />
        <button type="submit" disabled={!validX || !validZ}>
          进入三维
        </button>
      </form>
      {(!validX || !validZ) && (
        <div className="wb-error" role="alert">
          X 和 Z 须为 −29,999,984 至 29,999,984 之间的整数。
        </div>
      )}
    </>
  );
}

function TerrainMap({
  bookmarks,
  heat,
  toggleHeat,
  onCancel,
  busy,
  survey,
  extraction,
  center,
  spawn,
  regions,
  tiles,
  scale,
  onZoom,
  onJump,
}: Pick<
  WorldBrowserWorkbenchProps,
  'center' | 'spawn' | 'tiles' | 'onJump' | 'extraction' | 'survey' | 'onCancel' | 'busy'
> & {
  regions: ReadonlySet<string>;
  scale: number;
  onZoom: (delta: number) => void;
  bookmarks: readonly WorldBookmark[];
  heat: boolean;
  toggleHeat: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; x: number; z: number; anchor: Pair } | null>(null);
  const [pan, setPan] = useState<Pair | null>(null);
  const [hover, setHover] = useState<Pair | null>(null);
  const [focus, setFocus] = useState<Pair>();
  const view = pan ?? focus ?? center;
  const wheelState = useRef<{ at: Pair; scale: number } | undefined>(undefined);
  const jumpTimer = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (busy) window.clearTimeout(jumpTimer.current);
  }, [busy]);
  useLayoutEffect(() => {
    setFocus((p) => (p && clamp(p[0]) === center[0] && clamp(p[1]) === center[1] ? p : undefined));
    wheelState.current = undefined;
    window.clearTimeout(jumpTimer.current);
    return () => window.clearTimeout(jumpTimer.current);
  }, [center]);
  const [rubber, setRubber] = useState<[Pair, Pair]>();
  const marks = extraction?.selection;
  const lookup = useMemo(
    () => new Map(tiles.map((t) => [chunkKey(t.chunkX, t.chunkZ), t])),
    [tiles],
  );
  useEffect(() => setHover(null), [scale, center[0], center[1]]);
  const pointer: Pair = hover ?? [clamp(view[0]), clamp(view[1])];
  const info = readPoint(pointer, lookup, regions, survey?.atlas);
  const repaint = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    repaint.current = () => {
      const target = canvas.current;
      if (!target) return;
      drawOverview(
        target,
        view,
        scale,
        regions,
        tiles,
        spawn,
        marks,
        rubber,
        survey?.atlas,
        heat,
        extraction?.inspection?.blocked,
        extraction?.highlighted?.box,
        bookmarks,
      );
    };
    repaint.current();
    return () => {
      repaint.current = () => {};
    };
  }, [
    view,
    scale,
    regions,
    tiles,
    spawn,
    marks,
    rubber,
    survey,
    heat,
    bookmarks,
    extraction?.inspection,
    extraction?.highlighted,
  ]);
  useEffect(() => {
    const resize = new ResizeObserver(() => repaint.current());
    resize.observe(canvas.current!);
    return () => resize.disconnect();
  }, []);
  useEffect(() => {
    const cancel = () => {
      setRubber(undefined);
      drag.current = null;
      setPan(null);
      setHover(null);
    };
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, []);
  useEffect(() => {
    const el = canvas.current!;
    function wheel(e: WheelEvent) {
      e.preventDefault();
      e.stopPropagation();
      if (drag.current || !e.deltaY || (busy && marks)) return;
      // Stop an earlier off-centre jump immediately, not at the end of this
      // gesture's debounce: its late reply must not overwrite the new anchor.
      if (!marks) onCancel();
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dx = e.clientX - rect.left - rect.width / 2,
        dz = e.clientY - rect.top - rect.height / 2;
      const { at, scale: s } = wheelState.current ?? { at: view, scale };
      const delta = Math.max(
        -1,
        Math.min(1, (-e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 120 : 1)) / 160),
      );
      const next = Math.min(16, Math.max(2 ** -17, s * 2 ** delta));
      window.clearTimeout(jumpTimer.current);
      if (s >= 16 && delta > 0 && !marks) {
        const x = at[0] + 0.5 + dx / s,
          z = at[1] + 0.5 + dz / s;
        wheelState.current = undefined;
        onJump(clamp(Math.floor(x)), clamp(Math.floor(z)), '3d', {
          x,
          z,
          u: 0.5 + dx / rect.width,
          v: 0.5 + dz / rect.height,
          scale: s,
        });
        return;
      }
      const bounded = (n: number) => Math.min(boundary, Math.max(-boundary, n));
      const [x, z] = anchoredCenter(at, [dx, dz], s, next);
      const fixed: Pair = [bounded(x), bounded(z)];
      wheelState.current = { at: fixed, scale: next };
      setFocus(fixed);
      onZoom(Math.log2(next / s));
      jumpTimer.current = window.setTimeout(() => {
        wheelState.current = undefined;
        if (clamp(x) !== center[0] || clamp(z) !== center[1]) onJump(clamp(x), clamp(z), 'map');
      }, 125);
    }
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [onZoom, onJump, onCancel, busy, scale, view, center, marks]);
  function fit() {
    const c = canvas.current;
    if (!regions.size || !c) return;
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (const region of regions) {
      const [rx, rz] = region.split(',').map(Number) as [number, number];
      left = Math.min(left, rx * 512);
      top = Math.min(top, rz * 512);
      right = Math.max(right, (rx + 1) * 512);
      bottom = Math.max(bottom, (rz + 1) * 512);
    }
    onZoom(
      Math.log2(
        (0.9 * Math.min(c.clientWidth / (right - left), c.clientHeight / (bottom - top))) / scale,
      ),
    );
    onJump(clamp((left + right) / 2), clamp((top + bottom) / 2), 'map');
  }
  function point(clientX: number, clientY: number): Pair {
    const rect = canvas.current!.getBoundingClientRect();
    return [
      clamp(view[0] + (clientX - rect.left - rect.width / 2) / scale),
      clamp(view[1] + (clientY - rect.top - rect.height / 2) / scale),
    ];
  }
  function offset(clientX: number, clientY: number): Pair {
    const d = drag.current!;
    return [
      clamp(d.anchor[0] + (d.x - clientX) / scale),
      clamp(d.anchor[1] + (d.z - clientY) / scale),
    ];
  }
  function reset() {
    setRubber(undefined);
    drag.current = null;
    setPan(null);
    setHover(null);
  }
  return (
    <>
      {survey && (
        <SurveyBar
          survey={survey}
          center={view}
          fit={fit}
          showHeat={heat}
          toggleHeat={toggleHeat}
          jump={(x, z) => {
            onZoom(Math.log2(2 / scale));
            onJump(x, z, 'map');
          }}
        />
      )}
      <div className="wb-map">
        <canvas
          ref={canvas}
          aria-label="主世界地图"
          tabIndex={0}
          onPointerDown={(e) => {
            if (drag.current || !e.isPrimary || e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            window.clearTimeout(jumpTimer.current);
            wheelState.current = undefined;
            drag.current = { id: e.pointerId, x: e.clientX, z: e.clientY, anchor: view };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) setHover(point(e.clientX, e.clientY));
            else if (d.id === e.pointerId) {
              setHover(null);
              if (extraction?.pickRoof) return;
              if (marks) setRubber([point(d.x, d.z), point(e.clientX, e.clientY)]);
              else setPan(offset(e.clientX, e.clientY));
            }
          }}
          onPointerUp={(e) => {
            if (drag.current?.id !== e.pointerId) return;
            if (extraction?.pickRoof) {
              if (Math.hypot(e.clientX - drag.current.x, e.clientY - drag.current.z) < 5)
                extraction.pickRoof(point(e.clientX, e.clientY));
              reset();
              return;
            }
            if (marks && extraction) {
              if (busy || Math.hypot(e.clientX - drag.current.x, e.clientY - drag.current.z) < 3) {
                reset();
                return;
              }
              const [x, z] = point(drag.current.x, drag.current.z);
              const [u, v] = point(e.clientX, e.clientY);
              extraction.draw([
                [Math.min(x, u), marks.bounds[0][1], Math.min(z, v)],
                [Math.max(x, u), marks.bounds[1][1], Math.max(z, v)],
              ]);
              reset();
              return;
            }
            const next = offset(e.clientX, e.clientY);
            const moved = Math.hypot(e.clientX - drag.current.x, e.clientY - drag.current.z) > 3;
            reset();
            if (moved) onJump(...next, 'map');
          }}
          onPointerCancel={reset}
          onLostPointerCapture={reset}
          onPointerLeave={() => setHover(null)}
          onDoubleClick={(e) => !marks && onJump(...point(e.clientX, e.clientY), '3d')}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
            const step = Math.max(1, Math.round(48 / scale));
            const shifts: Record<string, Pair> = {
              ArrowLeft: [-step, 0],
              ArrowRight: [step, 0],
              ArrowUp: [0, -step],
              ArrowDown: [0, step],
            };
            const shift = shifts[e.key];
            if (shift) onJump(clamp(center[0] + shift[0]), clamp(center[1] + shift[1]), 'map');
            else if (e.key === 'Enter') onJump(...center, '3d');
            else if (e.key === '+' || e.key === '=') onZoom(1);
            else if (e.key === '-') onZoom(-1);
            else if (e.key === 'Escape' && drag.current) reset();
            else return;
            e.stopPropagation();
            e.preventDefault();
          }}
        />
        <div className="wb-zoom">
          <ToolButton
            compact
            label="放大地图"
            icon={Plus}
            onClick={() => onZoom(1)}
            disabled={scale >= 16}
          />
          <ToolButton
            compact
            label="缩小地图"
            icon={Minus}
            onClick={() => onZoom(-1)}
            disabled={scale <= 2 ** -17}
          />
        </div>
        {!regions.size && !tiles.length && <span className="wb-empty">未发现可浏览的区域</span>}
        {(survey?.atlas.layers?.labels !== false || marks) && (
          <>
            <div className="wb-scale">
              <span />
              {Number((64 / scale).toFixed(1))} 格
            </div>
            <span className="wb-help">
              {marks
                ? extraction?.pickRoof
                  ? '单击目标屋顶'
                  : extraction?.cutting
                    ? '拖动扣除范围'
                    : '拖动框选范围'
                : '拖动平移 · 滚轮缩放 · 双击进入三维'}
            </span>
          </>
        )}
        {info.diagnostic && (
          <div className="wb-error wb-diagnostic" title={info.diagnostic}>
            {info.diagnostic}
          </div>
        )}
      </div>
      <div className="wb-readout">
        <strong>
          X {pointer[0]}　Z {pointer[1]}
        </strong>
        <span>{info.label}</span>
        <span>
          区块 {info.chunkX}, {info.chunkZ}
        </span>
        <span>
          区域 {info.regionX}, {info.regionZ}
        </span>
      </div>
    </>
  );
}

export function WorldBrowserWorkbench(props: WorldBrowserWorkbenchProps) {
  return <WorldBrowser key={props.source.sourceId} {...props} />;
}
function WorldBrowser({
  editable,
  survey,
  onBack,
  extraction,
  source,
  regions,
  dimensions,
  spawn,
  center,
  mapScale,
  tiles,
  mode,
  busy,
  error,
  progress,
  onJump,
  onMode,
  cityView,
  onCancel,
  onClose,
}: WorldBrowserWorkbenchProps) {
  const [zoom, setZoom] = useState(3);
  useLayoutEffect(() => {
    if (mapScale !== undefined && mapScale > 0)
      setZoom(Math.min(4, Math.max(-17, Math.log2(mapScale))));
  }, [mapScale]);
  const changeZoom = useCallback(
    (delta: number) => setZoom((z) => Math.max(-17, Math.min(4, z + delta))),
    [],
  );
  const [bookmarks, setBookmarks] = useState<WorldBookmark[]>([]);
  const [heat, setHeat] = useState(true);
  const [jumpOpen, setJumpOpen] = useState(false);
  const isMap = mode === 'map';
  useEffect(() => setJumpOpen(false), [center]);
  const regionSet = useMemo(() => new Set(regions.map((r) => chunkKey(...r))), [regions]);
  const place = chunkKey(...center);
  const saved = bookmarks.some((b) => b.id === place);
  const label = source.displayName + ' · ' + platforms[source.platform] + ' ' + source.version;
  function toggleBookmark() {
    setBookmarks(
      saved
        ? bookmarks.filter((b) => b.id !== place)
        : [
            ...bookmarks,
            {
              id: place,
              label: 'X ' + center[0] + '　Z ' + center[1],
              worldX: center[0],
              worldZ: center[1],
            },
          ],
    );
  }
  return (
    <section
      className={'wb-panel ' + (isMap ? 'wb-overview' : 'wb-three')}
      aria-label={editable ? '世界编辑与定位' : '只读世界浏览'}
    >
      <div className="wb-row wb-header">
        <ToolButton
          icon={ArrowLeft}
          label="返回上一处"
          compact
          disabled={!onBack || busy}
          onClick={() => onBack?.()}
        />
        <ToolButton
          icon={MapIcon}
          label="地图"
          active={isMap}
          onClick={() => {
            setJumpOpen(false);
            onMode('map');
          }}
        />
        <ToolButton icon={Box} label="三维" active={!isMap} onClick={() => onMode('3d')} />
        {!isMap && cityView && (
          <ToolButton
            icon={Building2}
            label={cityView.wide ? '回到街区' : '全城远景'}
            title={
              cityView.wide
                ? '恢复查看全城前的机位'
                : cityView.enabled
                  ? '拉远查看已读取的建筑、山体与海岸线'
                  : '请在远景与视距中开启自动 LOD'
            }
            disabled={busy || (!cityView.enabled && !cityView.wide)}
            onClick={cityView.run}
            active={cityView.wide}
          />
        )}

        <span className="wb-locked">
          {!editable && <LockKeyhole aria-hidden="true" />}
          {editable ? (isMap ? '双击进入编辑' : '编辑中') : '只读'}
        </span>
        {isMap ? (
          <span className="wb-name" title={label}>
            {label}
          </span>
        ) : (
          <span className="wb-name" title={label}>
            X {center[0]} · Z {center[1]}
          </span>
        )}
        {isMap ? (
          <select
            className="wb-dimensions"
            aria-label="世界维度"
            value="overworld"
            onChange={() => {}}
          >
            <option value="overworld">主世界</option>
            {dimensions
              .filter((d) => d !== 'overworld')
              .map((d) => (
                <option key={d} disabled value={d}>
                  {names[d] ?? d} · 暂不支持
                </option>
              ))}
          </select>
        ) : (
          <ToolButton
            label="坐标跳转"
            icon={LocateFixed}
            compact
            active={jumpOpen}
            onClick={() => setJumpOpen(!jumpOpen)}
          />
        )}
        {extraction?.toggle}
        {busy && <ToolButton compact label="取消加载" icon={Square} onClick={onCancel} />}
        <ToolButton compact label="退出浏览" icon={X} onClick={onClose} />
      </div>
      {(isMap || jumpOpen) && (
        <div className="wb-navigation">
          <Coordinates key={place} center={center} onJump={onJump} />
          {isMap && (
            <div className="wb-row wb-actions">
              <ToolButton
                label="返回出生点"
                icon={Home}
                compact
                title={'出生点 ' + spawn.join(', ')}
                onClick={() => onJump(...spawn, 'map')}
              />
              <ToolButton
                label="刷新地图"
                icon={RefreshCw}
                compact
                disabled={busy}
                onClick={() => onJump(...center, 'map')}
              />
              <ToolButton
                label={saved ? '删除书签' : '保存书签'}
                icon={BookmarkPlus}
                compact
                active={saved}
                onClick={toggleBookmark}
              />
              <label className="wb-select">
                <Bookmark aria-hidden="true" />
                <select
                  aria-label="坐标书签"
                  value=""
                  disabled={!bookmarks.length}
                  onChange={(e) => {
                    const b = bookmarks.find((item) => item.id === e.target.value);
                    if (b) onJump(b.worldX, b.worldZ, 'map');
                  }}
                >
                  <option value="" disabled>
                    书签 {bookmarks.length}
                  </option>
                  {bookmarks.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.label}
                    </option>
                  ))}
                </select>
              </label>
              <RegionJump regions={regions} onJump={onJump} />
            </div>
          )}
        </div>
      )}
      {extraction?.panel}
      {(busy || progress) && (
        <div className="wb-progress" role="status">
          {progress || '正在读取世界…'}
        </div>
      )}
      {error && (
        <div className="wb-error" role="alert" title={error}>
          {error}
        </div>
      )}
      {isMap && (
        <>
          <TerrainMap
            bookmarks={bookmarks}
            heat={heat}
            toggleHeat={() => setHeat(!heat)}
            onCancel={onCancel}
            busy={busy}
            survey={survey}
            extraction={extraction}
            center={center}
            spawn={spawn}
            tiles={tiles}
            regions={regionSet}
            scale={2 ** zoom}
            onZoom={changeZoom}
            onJump={onJump}
          />
          <div className="wb-legend" aria-label="地图图例">
            {Object.entries(legend).map(([key, [name, color]]) => (
              <span key={key}>
                <i style={{ background: color }} />
                {name}
              </span>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function RegionJump({ regions, onJump }: Pick<WorldBrowserWorkbenchProps, 'regions' | 'onJump'>) {
  const [page, setPage] = useState(0);
  const size = 64;
  const start = Math.min(page, Math.max(0, Math.ceil(regions.length / size) - 1)) * size;
  return (
    <label className="wb-select">
      <Compass aria-hidden="true" />
      <select
        aria-label="已发现区域"
        value=""
        disabled={!regions.length}
        onChange={(e) => {
          const key = e.target.value;
          if (key === 'next' || key === 'prev') {
            setPage(start / size + (key === 'next' ? 1 : -1));
            return;
          }
          const r = regions[Number(key)];
          if (r) onJump(clamp(r[0] * 512 + 256), clamp(r[1] * 512 + 256), 'map');
        }}
      >
        <option disabled value="">
          区域 {regions.length}
        </option>
        {start > 0 && <option value="prev">上一页</option>}
        {regions.slice(start, start + size).map(([x, z], i) => (
          <option key={start + i} value={start + i}>
            区域 {x}, {z}
          </option>
        ))}
        {start + size < regions.length && <option value="next">下一页</option>}
      </select>
    </label>
  );
}
