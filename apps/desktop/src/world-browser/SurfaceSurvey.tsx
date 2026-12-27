import { useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, Pause, Play, ScanSearch, Grid2X2, Tags, Sun } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import { blockColor } from '@owf/viewport';
import type { PackSource } from '@owf/client';
import { worldColors } from '../../../../packages/viewport/src/world-colors';
import { WorldLayers } from '../../../../packages/client/src/world-browser/world-layers';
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
export type SurveyControls = SurveyState & { configure: (paused: boolean, pace: Pace) => void };
const color = (id: string) => (/^minecraft:(flowing_)?water$/.test(id) ? 0x3f76e4 : blockColor(id));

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
    const task = new SurfaceSurvey(session, color, (s) =>
      setActive({
        owner: session,
        survey: { ...s, configure: (paused, pace) => task.configure(paused, pace) },
      }),
    );
    const regions = new Set(session.source.regions.map(([x, z]) => chunkKey(x, z)));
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
}: {
  survey: SurveyControls;
  jump: (x: number, z: number) => void;
  fit: () => void;
  showHeat: boolean;
  toggleHeat: () => void;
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
    volatile,
    indexing,
    configure,
  } = survey;
  const peaks = atlas.hotspots();
  const phase = finished
    ? failed
      ? '扫描结束'
      : '底图完成'
    : paused
      ? '已暂停'
      : indexing
        ? '索引中'
        : '补图中';
  return (
    <div
      className="wb-survey wb-row"
      aria-label="地表底图"
      data-surface-done={done}
      data-surface-restored={restored}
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
          <span
            data-hd-tiles={atlas.layers.stats.tiles}
            title={
              '逐格高清瓦片 · 待载窗口 ' +
              atlas.layers.stats.pending +
              ' · 读取失败 ' +
              atlas.layers.stats.failed
            }
          >
            高清 {atlas.layers.stats.tiles}
          </span>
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
      <div className="wb-coverage" title="只扫描地表。热区是建筑线索，选定后再精确识别。">
        <progress max={Math.max(1, total)} value={done} aria-label="已读取地表区块" />
        <span>
          {phase} {done} / {total}
        </span>
      </div>
      {restored > 0 && <span>续读 {restored}</span>}
      {atlas.restricted > 0 && (
        <span className="wb-warning" title="方块实体有冲突的区块可浏览，禁止提取。">
          仅浏览 {atlas.restricted} 块
        </span>
      )}
      {!finished && (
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
        </>
      )}
      {failed > 0 && (
        <span className="wb-warning" title={diagnostic}>
          未读 {failed} 项
        </span>
      )}
      {volatile && (
        <span className="wb-warning" title="本地缓存不可用或已满，重新打开后会重新扫描">
          仅本次缓存
        </span>
      )}
    </div>
  );
}
