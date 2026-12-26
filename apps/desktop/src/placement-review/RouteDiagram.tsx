import { useId } from 'react';
import type { PlacementAsset, PlacementOption } from './placement';

// Plan view only. The host supplies the transformed footprint corner, entrances and full route.
export function RouteDiagram({
  choice,
  asset,
}: {
  choice: PlacementOption;
  asset: PlacementAsset;
}) {
  const grid = useId();
  const [ax, , az] = choice.anchor;
  const rotated = choice.rotation === 90 || choice.rotation === 270;
  const width = asset.size[rotated ? 2 : 0],
    length = asset.size[rotated ? 0 : 2];
  let left = ax,
    top = az,
    right = ax + width,
    bottom = az + length;
  for (const group of [choice.path, choice.entrances]) {
    for (const [x, , z] of group) {
      left = Math.min(left, x);
      top = Math.min(top, z);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, z + 1);
    }
  }
  const w = right - left + 2,
    h = bottom - top + 2;
  const step = Math.max(1, Math.ceil(Math.max(w, h) / 36));
  const end = choice.path.at(-1);
  return (
    <div className="pr-diagram">
      <svg viewBox={[0, 0, w, h].join(' ')} role="img" aria-label="方案俯视图">
        <defs>
          <pattern id={grid} width={step} height={step} patternUnits="userSpaceOnUse">
            <path
              d={'M0 ' + step + ' V0 H' + step}
              stroke="#4b5662"
              strokeWidth={step * 0.045}
              fill="none"
            />
          </pattern>
        </defs>
        <rect width={w} height={h} fill={'url(#' + grid + ')'} />
        <rect
          x={ax - left + 1}
          y={az - top + 1}
          width={width}
          height={length}
          fill="#284e70"
          stroke="#78bfff"
          strokeWidth={0.1}
        />
        <polyline
          points={choice.path.map(([x, , z]) => x - left + 1.5 + ',' + (z - top + 1.5)).join(' ')}
          stroke="#65e3b0"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={0.56}
        />
        {choice.entrances.map(([x, , z], i) => (
          <rect key={i} x={x - left + 1} y={z - top + 1} width={1} height={1} fill="#ffd585" />
        ))}
        {end && (
          <circle
            cx={end[0] - left + 1.5}
            cy={end[2] - top + 1.5}
            r={0.5}
            fill="white"
            stroke="#1e604d"
            strokeWidth={0.12}
          />
        )}
      </svg>
      <div className="pr-key">
        <span>北 ↑</span>
        <span>占地</span>
        <span>入口</span>
        <span>接路</span>
        <span>终点</span>
      </div>
    </div>
  );
}
