import { forwardRef, useImperativeHandle, useRef } from 'react';
export type CompassHandle = { rotate: (dirs: { x: number; y: number; z: number }[]) => void };

// Update the tiny overlay directly on orbit changes, without re-rendering panels.
export const Compass = forwardRef<CompassHandle>(function Compass(_, ref) {
  const svg = useRef<SVGSVGElement>(null);
  useImperativeHandle(
    ref,
    () => ({
      rotate(dirs) {
        dirs.forEach(({ x, y, z }, i) => {
          const g = svg.current?.children[i];
          if (!g) return;
          const line = g.querySelector('line')!;
          line.setAttribute('x2', String(25 * x));
          line.setAttribute('y2', String(-25 * y));
          g.querySelector('g')!.setAttribute(
            'transform',
            'translate(' + 25 * x + ' ' + -25 * y + ')',
          );
          g.setAttribute('opacity', String(z < 0 ? 0.75 : 1));
        });
      },
    }),
    [],
  );
  return (
    <svg ref={svg} className="compass" viewBox="-36 -36 72 72" aria-label="世界坐标轴" role="img">
      {['X', 'Y', 'Z'].map((axis) => (
        <g key={axis} style={{ color: 'var(--ui-' + axis.toLowerCase() + ')' }}>
          <line stroke="currentColor" strokeWidth="1.7" />
          <g>
            <circle fill="currentColor" r="7" />
            <text y="3.4" textAnchor="middle" fontSize="10" fontWeight="700" fill="#141617">
              {axis}
            </text>
          </g>
        </g>
      ))}
    </svg>
  );
});
