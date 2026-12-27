import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Crosshair,
  Pause,
  Play,
  ScanSearch,
  Grid2X2,
  Tags,
  Sun,
  LocateFixed,
  RotateCcw,
  Square,
} from 'lucide-react';
import { ToolButton } from '@owf/ui';
import { blockColor } from '@owf/viewport';
import type { PackSource } from '@owf/client';
import { worldColors } from '../../../../packages/viewport/src/world-colors';
import { WorldLayers } from '../../../../packages/client/src/world-browser/world-layers';
import { mapColor } from '../../../../packages/client/src/world-browser/map-pixels';
import { chunkKey } from '../../../../packages/client/src/world-browser/coords';
import type { WorldLayerOptions as LayerOptions } from '../../../../packages/client/src/world-browser/world-profile';
import type { DesktopWorld } from '../../../../packages/client/src/world-browser/desktop';
import {
  SurfaceSurvey,
  type SurveyState,
  type Pace,
} from '../../../../packages/client/src/world-browser/survey';
import type { Pair } from './overview';

export type WorldLayerOptions = LayerOptions & { packs?: readonly PackSource[] };
export type SurveyControls = SurveyState & {
  configure: (paused: boolean, pace: Pace) => void;
  cancel: () => void;
  retry: () => void;
};
const color = (id: string) => mapColor(id, blockColor);

export function useSurfaceSurvey(
  session: DesktopWorld | undefined,
  center: Pair | undefined,
  busy: boolean,
  options: WorldLayerOptions = {},
) {
  const ref = useRef<SurfaceSurvey | null>(null);
  const [active, setActive] = useState<{ owner: DesktopWorld; survey: SurveyControls }>();
  const stack = useMemo(
    () => (options.packs?.length ? worldColors(options.packs) : undefined),
    [options.packs, options.packKey],
  );
  useEffect(() => {
    if (!session) {
      setActive(undefined);
      return;
    }
    const task = new SurfaceSurvey(
      session,
      color,
      (s) =>
        setActive({
          owner: session,
          survey: {
            ...s,
            configure: (paused, pace) => task.configure(paused, pace),
            cancel: () => task.cancel(),
            retry: () => void task.retry(),
          },
        }),
      undefined,
      'aerial-2',
    );
    const regions = new Set(session.source.regions.map(([x, z]) => chunkKey(x, z)));
    task.atlas.metrics = session.metrics;
    task.atlas.firstPaint = task.redraw;
    task.atlas.layers = new WorldLayers(
      session,
      color,
      task.redraw,
      (cx, cz) => {
        const region = chunkKey(Math.floor(cx / 32), Math.floor(cz / 32));
        const sheet = task.atlas.sheets.get(region);
        if (!sheet) return regions.has(region);
        const status = sheet.status[(cx & 31) + 32 * (cz & 31)];
        return status === 1 || status === 2 || status === 5;
      },
      task.readFine,
      (at) => task.setFocus(at),
    );
    ref.current = task;
    void task.run();
    return () => {
      task.close();
      ref.current = null;
    };
  }, [session]);
  useEffect(() => {
    ref.current?.atlas.layers?.setOptions({
      ...options,
      prepare: stack?.prepare,
      color: options.color ?? stack?.color,
      texture: options.texture ?? stack?.texture,
    });
  });
  useEffect(() => {
    if (center) ref.current?.setFocus(center, busy);
  }, [busy, center, session]);
  return active?.owner === session ? active?.survey : undefined;
}
export function SurveyBar({
  survey,
  jump,
  fit,
  showHeat,
  toggleHeat,
  center,
}: {
  survey: SurveyControls;
  jump: (x: number, z: number) => void;
  fit: () => void;
  showHeat: boolean;
  toggleHeat: () => void;
  center: Pair;
}) {
  const {
    atlas,
    done,
    total,
    failed,
    restored,
    paused,
    pace,
    finished,
    diagnostic,
    readingAt,
    waiting,
    volatile,
    indexing,
    configure,
    cancelled,
    cancel,
    retry,
  } = survey;
  const peaks = atlas.hotspots();
  const hd = atlas.layers?.stats;
  const perf = atlas.metrics?.snapshot();
  const location = readingAt ? 'X ' + readingAt[0] + ' Z ' + readingAt[1] : '';
  const waitHint =
    waiting === 'foreground'
      ? '先加载当前位置，停下后继续补图'
      : waiting === 'reading'
        ? '正在读取 ' + location
        : waiting === 'index'
          ? '正在核对区域和本地缓存'
          : '';
  const phase = cancelled
    ? '已取消'
    : paused
      ? '已暂停'
      : finished
        ? failed
          ? '扫描结束'
          : '底图完成'
        : indexing
          ? '索引中'
          : '补图中';
  return (
    <div
      className="wb-survey wb-row"
      aria-label="地表底图"
      data-surface-done={done}
      data-surface-restored={restored}
      data-open-ms={perf?.openMs}
      data-first-window-ms={perf?.firstWindowMs}
      data-first-map-ms={perf?.firstMapMs}
      data-first-mesh-ms={perf?.firstMeshMs}
      data-last-window-ms={perf?.lastWindowMs}
      data-jump-count={perf?.jumpCount}
      data-jump-p95-ms={perf?.jumpP95}
      data-map-p95-ms={perf?.paintP95}
      data-hd-bytes={hd?.bytes}
      data-hd-tiles={hd?.tiles}
      data-hd-pending={hd?.pending}
    >
      <ToolButton compact label="全图适配" icon={Crosshair} onClick={fit} />
      {atlas.layers && (
        <>
          <ToolButton
            compact
            label="区块网格"
            icon={Grid2X2}
            active={atlas.layers.grid}
            onClick={() => atlas.layers!.toggle('grid')}
          />
          <ToolButton
            compact
            label="地图标注"
            icon={Tags}
            active={atlas.layers.labels}
            onClick={() => atlas.layers!.toggle('labels')}
          />
          <ToolButton
            compact
            label="地表明暗"
            icon={Sun}
            active={atlas.layers.shadows}
            onClick={() => atlas.layers!.toggle('shadows')}
          />
        </>
      )}
      <ToolButton
        compact
        label="显示建筑热区"
        active={showHeat}
        icon={ScanSearch}
        onClick={toggleHeat}
      />
      <select
        aria-label="建筑热区"
        value=""
        disabled={!peaks.length}
        onChange={(e) => {
          const p = peaks[Number(e.target.value)];
          if (p) jump(p.x, p.z);
        }}
      >
        <option value="" disabled>
          建筑热区 {peaks.length}
        </option>
        {peaks.map(({ x, z, chunks }, i) => (
          <option key={x + ',' + z} value={i}>
            #{i + 1} · X {x} Z {z} · {chunks} 个线索区块
          </option>
        ))}
      </select>
      <details className="wb-coverage">
        <summary aria-label="地图诊断">
          {phase} · 诊断{failed > 0 ? ' · 未读 ' + failed : ''}
          {waitHint && <span className="wb-warning"> · {waitHint}</span>}
        </summary>
        <div className="wb-diagnostics" aria-label="地图加载记录">
          <div className="wb-row">
            <progress max={Math.max(1, total, done)} value={done} aria-label="已读取地表区块" />
            <span>
              地表 {done} / {Math.max(total, done)} 区块
            </span>
            {restored > 0 && <span>续读 {restored}</span>}
            {atlas.restricted > 0 && (
              <span className="wb-warning" title="方块实体有冲突的区块可浏览，禁止提取。">
                仅浏览 {atlas.restricted} 块
              </span>
            )}
          </div>
          {!finished && !cancelled && !paused && (waitHint || location) && (
            <span role="status">
              {waitHint || '正在读取 ' + location}
              {done === 0 && failed > 0 ? '，已跳过无法读取的区块' : ''}
            </span>
          )}
          <div className="wb-row">
            {!cancelled && (!finished || !!hd?.pending || paused) && (
              <>
                <select
                  aria-label="后台补图速度"
                  value={pace}
                  onChange={(e) => configure(paused, e.target.value as Pace)}
                >
                  <option value="slow">低速</option>
                  <option value="normal">标准</option>
                  <option value="fast">快速</option>
                </select>
                <ToolButton
                  compact
                  label={paused ? '继续补图' : '暂停补图'}
                  icon={paused ? Play : Pause}
                  onClick={() => configure(!paused, pace)}
                />
                <ToolButton compact label="取消补图" icon={Square} onClick={cancel} />
              </>
            )}
            <ToolButton
              label="定位缺页"
              icon={LocateFixed}
              disabled={!failed && done >= total}
              onClick={() => {
                const p = atlas.nearestGap(center);
                if (p) jump(...p);
              }}
            />
            <ToolButton
              label="重试缺页"
              icon={RotateCcw}
              disabled={!cancelled && !failed && !hd?.failed && !hd?.over}
              onClick={retry}
            />
          </div>
          {hd && (
            <span>
              高清 {hd.tiles} 区块 · 待载 {hd.pending} 窗 · 已复用 {hd.restored} ·{' '}
              {(hd.bytes / 1048576).toFixed(1)} MiB
            </span>
          )}
          {perf && (
            <span title="窗口计时不含 GPU 上传。地图绘制为 Canvas CPU 提交耗时。">
              打开 {perf.openMs ?? '—'} ms · 首窗 {perf.firstWindowMs ?? '—'} ms · 首图{' '}
              {perf.firstMapMs ?? '—'} ms
              {perf.jumpCount > 0 && ' · 跳转 P95 ' + perf.jumpP95 + ' ms'}
              {perf.paintP95 !== undefined && ' · 绘制 P95 ' + perf.paintP95 + ' ms'}
            </span>
          )}
          {!!hd?.failed && (
            <span className="wb-warning">高清读取失败 {hd.failed} 次，已保留概览。</span>
          )}
          {failed > 0 && (
            <span className="wb-warning" title={diagnostic}>
              未读 {failed} 项{diagnostic ? ' · ' + diagnostic : ''}
            </span>
          )}
          {volatile && (
            <span className="wb-warning" title="本地缓存不可用或已满，重新打开后会重新扫描">
              仅本次缓存
            </span>
          )}
        </div>
      </details>
    </div>
  );
}
