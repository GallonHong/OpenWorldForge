import { Compass, Map as MapIcon, X } from 'lucide-react';
import { Foldout, Panel, Property, ToolButton } from '@owf/ui';
import type {
  OverviewBenchmarkMetrics,
  WorldBookmark,
  WorldSourceDescriptor,
} from '../../../../packages/client/src/world-browser';
import './world-browser.css';

export interface WorldBrowserWorkbenchProps {
  source: WorldSourceDescriptor;
  cacheSize: number;
  cachePeak: number;
  discardedStale: number;
  bookmarks: readonly WorldBookmark[];
  benchmark1024?: OverviewBenchmarkMetrics;
  benchmark4096?: OverviewBenchmarkMetrics;
  onJumpBookmark: (b: WorldBookmark) => void;
  onCancelPending: () => void;
}

export function WorldBrowserWorkbench({
  source,
  cacheSize,
  cachePeak,
  discardedStale,
  bookmarks,
  benchmark1024,
  benchmark4096,
  onJumpBookmark,
  onCancelPending,
}: WorldBrowserWorkbenchProps) {
  return (
    <Panel icon={MapIcon} label="整图只读总览">
      <div className="wb-panel">
        <Property label="来源">{`${source.displayName}（只读）`}</Property>
        <Property label="平台版本">{`${source.platform} · ${source.version}`}</Property>
        <Property label="缓存统计">{`当前 ${cacheSize} / 峰值 ${cachePeak} · 丢弃过期 ${discardedStale}`}</Property>
        <div className="wb-legend" aria-label="地图图例">
          <span className="wb-badge">loaded：已载入</span>
          <span className="wb-badge">ungenerated：未生成</span>
          <span className="wb-badge">corrupted：损坏记录</span>
          <span className="wb-badge">readOnly：禁止写出</span>
        </div>
        <div className="wb-row">
          <ToolButton icon={X} label="取消加载队列" onClick={onCancelPending} />
        </div>
        <Foldout label={`坐标书签 (${bookmarks.length})`}>
          {bookmarks.map((b) => (
            <ToolButton
              key={b.id}
              icon={Compass}
              label={`${b.label} (${b.worldX}, ${b.worldZ})`}
              onClick={() => onJumpBookmark(b)}
            />
          ))}
        </Foldout>
        {benchmark1024 && benchmark4096 && (
          <Foldout label="1024² vs 4096² 基准">
            <Property label="1024² 峰值 / 耗时">{`${benchmark1024.cachePeakTiles} 页 / ${benchmark1024.roundTrip10Ms} ms`}</Property>
            <Property label="4096² 峰值 / 耗时">{`${benchmark4096.cachePeakTiles} 页 / ${benchmark4096.roundTrip10Ms} ms`}</Property>
          </Foldout>
        )}
      </div>
    </Panel>
  );
}
