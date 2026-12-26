import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Layers } from 'lucide-react';
import { Select } from '@owf/ui';
import type { Point2 } from '../../../../packages/client/src/suitability';
import type { SuitabilityCell, SuitabilityReport, ReportCandidate } from './SuitabilityWorkbench';

const layers = {
  cost: '适宜性代价',
  groundY: '地面高度',
  slope: '坡度',
  relief: '相对高差',
  distanceToWater: '距水距离',
};
type Layer = keyof typeof layers;
const ramp = [
  '#2d8d79',
  '#50a080',
  '#76b084',
  '#a8bc82',
  '#ccc27d',
  '#e1b96c',
  '#e29c59',
  '#ce7648',
  '#b85c43',
];
const num = (value?: number | null) =>
  value != null && Number.isFinite(value) ? String(Number(value.toFixed(3))) : '未知';
function metric(cell: SuitabilityCell | undefined, layer: Layer) {
  if (!cell || cell.groundY == null || cell.protectedConflict) return null;
  const value = cell[layer];
  return value != null && Number.isFinite(value) ? value : null;
}

function position([x, z]: Point2, [x0, z0]: Point2, width: number, height: number) {
  return { left: ((x - x0 + 0.5) / width) * 100 + '%', top: ((z - z0 + 0.5) / height) * 100 + '%' };
}

type HeatmapProps = {
  facts: SuitabilityReport['facts'];
  candidates: readonly ReportCandidate[];
  selected: Point2;
  onSelect: (point: Point2) => void;
};
export function TerrainHeatmap({ facts, candidates, selected, onSelect }: HeatmapProps) {
  const [layer, setLayer] = useState<Layer>('cost');
  const [hover, setHover] = useState<Point2 | null>(null);
  const map = useRef<HTMLCanvasElement>(null);
  const { min, max } = facts.validRange;
  const width = max[0] - min[0] + 1,
    height = max[1] - min[1] + 1;
  const valid =
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= 256 &&
    height <= 256;
  const index = useMemo(() => {
    const grid = new Map<number, SuitabilityCell>();
    let low = Infinity,
      high = -Infinity;
    for (const cell of facts.cells) {
      if (cell.x < min[0] || cell.x > max[0] || cell.z < min[1] || cell.z > max[1]) continue;
      grid.set((cell.z - min[1]) * width + cell.x - min[0], cell);
      const value = metric(cell, layer);
      if (value !== null) {
        low = Math.min(low, value);
        high = Math.max(high, value);
      }
    }
    return { grid, low, high };
  }, [facts, layer, min, max, width]);
  useLayoutEffect(() => {
    if (!valid || !map.current) return;
    const canvas = map.current;
    const ctx = canvas.getContext('2d')!;
    const step = 8;
    canvas.width = width * step;
    canvas.height = height * step;
    for (let i = 0; i < width * height; i++) {
      const cell = index.grid.get(i);
      const x = (i % width) * step,
        y = Math.floor(i / width) * step;
      const value = metric(cell, layer);
      const isProtected = cell?.protectedConflict;
      const unknown = cell?.groundY == null;
      const offset =
        value === null
          ? 0
          : Math.round(
              ((value - index.low) / Math.max(Number.EPSILON, index.high - index.low)) *
                (ramp.length - 1),
            );
      ctx.fillStyle = isProtected
        ? '#713749'
        : unknown
          ? '#343942'
          : value === null
            ? '#6a7180'
            : ramp[offset]!;
      ctx.fillRect(x, y, step, step);
      if (isProtected) {
        ctx.fillStyle = '#ff8c91';
        for (let j = 0; j < step; j++) ctx.fillRect(x + j, y + step - 1 - j, 1, Math.min(2, j + 1));
      } else if (unknown) {
        ctx.fillStyle = '#8b94a3';
        ctx.fillRect(x + 3, y + 3, 2, 2);
      } else if (cell.waterY != null) {
        ctx.fillStyle = '#52c4ff';
        ctx.fillRect(x, y + 6, 8, 2);
      }
      if (Math.max(width, height) <= 48) {
        ctx.fillStyle = '#10182026';
        ctx.fillRect(x, y, 8, 1);
        ctx.fillRect(x, y, 1, 8);
      }
    }
  }, [index, layer, width, height, valid]);
  if (!valid)
    return (
      <div role="alert" className="su-alert">
        热图范围无效，单次最多显示 256 × 256 列。
      </div>
    );
  function at(clientX: number, clientY: number): Point2 {
    const rect = map.current!.getBoundingClientRect();
    return [
      Math.max(
        min[0],
        Math.min(max[0], min[0] + Math.floor(((clientX - rect.left) * width) / rect.width)),
      ),
      Math.max(
        min[1],
        Math.min(max[1], min[1] + Math.floor(((clientY - rect.top) * height) / rect.height)),
      ),
    ];
  }
  const point = hover ?? selected;
  const cell = index.grid.get((point[1] - min[1]) * width + point[0] - min[0]);
  const inRange = ([x, z]: Point2) => x >= min[0] && x <= max[0] && z >= min[1] && z <= max[1];
  const known = cell?.groundY != null && inRange(point);
  return (
    <section className="su-map" aria-label="地形事实">
      <div className="su-row su-mapbar">
        <Select label="热图图层" icon={Layers} value={layer} options={layers} onChange={setLayer} />
        <span className="su-muted">
          X {min[0]}…{max[0]}　Z {min[1]}…{max[1]}
        </span>
      </div>
      <div className="su-chart">
        <div
          className="su-matrix"
          style={{
            width: 'min(100cqw, ' + (width / height) * 100 + 'cqh)',
            aspectRatio: width + '/' + height,
          }}
        >
          <canvas
            ref={map}
            tabIndex={0}
            aria-label="地形适宜性热图"
            onPointerMove={(e) => setHover(at(e.clientX, e.clientY))}
            onPointerLeave={() => setHover(null)}
            onClick={(e) => onSelect(at(e.clientX, e.clientY))}
            onKeyDown={(e) => {
              const shifts: Record<string, Point2> = {
                ArrowLeft: [-1, 0],
                ArrowRight: [1, 0],
                ArrowUp: [0, -1],
                ArrowDown: [0, 1],
              };
              const delta = shifts[e.key];
              if (!delta || e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
              e.preventDefault();
              e.stopPropagation();
              setHover(null);
              onSelect([
                Math.min(max[0], Math.max(min[0], selected[0] + delta[0])),
                Math.min(max[1], Math.max(min[1], selected[1] + delta[1])),
              ]);
            }}
          />
          {candidates.map((c) => {
            const p: Point2 = [c.anchor[0], c.anchor[2]];
            return inRange(p) ? (
              <span
                aria-hidden="true"
                key={c.id}
                className="su-pin"
                data-excluded={!c.eligible}
                style={{
                  ...position(p, min, width, height),
                  transform: p[1] === min[1] ? 'translate(-50%, 4px)' : undefined,
                }}
              >
                {c.id.length <= 3 ? c.id : '•'}
              </span>
            ) : null;
          })}
          {inRange(point) && (
            <span
              className="su-cross"
              style={{
                ...position(point, min, width, height),
                width: 100 / width + '%',
                height: 100 / height + '%',
              }}
            />
          )}
        </div>
      </div>
      <div className="su-row su-legend">
        {Number.isFinite(index.low) ? (
          <span>
            {num(index.low)}
            <i className="su-ramp" />
            {num(index.high)}
          </span>
        ) : (
          <span>无可用数值</span>
        )}
        <span>
          <i className="su-water" />
          水面
        </span>
        <span>
          <i className="su-hatch" />
          保护
        </span>
        <span>
          <i className="su-dots" />
          未知列
        </span>
        <span>
          <i className="su-missing" />
          缺值
        </span>
      </div>
      <div className="su-readout">
        <div>
          <strong>
            X {point[0]}　Z {point[1]}
          </strong>
          {cell?.protectedConflict && inRange(point) ? (
            <span className="su-alert">保护区 · 不可用</span>
          ) : !known ? (
            <span className="su-muted">未知列 · 不可用</span>
          ) : (
            <span>
              {cell.waterY != null && cell.cost == null
                ? '水域 · 不可用'
                : '单格代价 ' + num(cell.cost)}
            </span>
          )}
        </div>
        <div>
          {known ? (
            <>
              <span>地面 Y {num(cell.groundY)}</span>
              <span>水位 {cell.waterY == null ? '—' : num(cell.waterY)}</span>
              <span title="与相邻四列的最大绝对高度差">坡度 {num(cell.slope)} 格/格</span>
            </>
          ) : (
            <span>缺少地表数据，不能用于选址。</span>
          )}
        </div>
        <div>
          {known && (
            <>
              <span title="距最近水面的曼哈顿距离">距水 {num(cell.distanceToWater)} 格</span>
              <span title="周围 3 × 3 列的地面高度差">相对高差 {num(cell.relief)} 格</span>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
