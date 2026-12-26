import { useLayoutEffect, useRef, useState } from 'react';
import type { XYZ } from '@owf/client';
import type { Block, Owner, Snapshot } from '../../../../packages/client/src/extraction';

const colors = ['#f1aa49', '#51a8e6', '#52bf91', '#d192ef', '#535860'];
export function ReviewMap({
  src,
  blocks,
  owners,
  layer,
  isolated,
  side,
  seeds,
  picked,
  onPick,
}: {
  src: Snapshot;
  blocks: Block[];
  owners: Owner[];
  layer: number | null;
  isolated: boolean;
  side: 1 | 2;
  seeds: XYZ[];
  picked?: Block;
  onPick: (block: Block) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const hits = useRef(new Map<number, Block>());
  const [hover, setHover] = useState<Block>();
  const [w, , d] = src.size;
  const [x0, , z0] = src.min;
  const scale = Math.max(1, Math.floor(900 / Math.max(w, d)));
  useLayoutEffect(() => {
    const ctx = canvas.current!.getContext('2d')!;
    ctx.clearRect(0, 0, w * scale, d * scale);
    const mask = new Map<number, Owner>();
    hits.current.clear();
    blocks.forEach((b, i) => {
      if (layer !== null && b.y !== layer) return;
      const tag = owners[i]!;
      if (isolated && !(tag & side)) return;
      const key = (b.z - z0) * w + b.x - x0;
      if ((hits.current.get(key)?.y ?? -Infinity) > b.y) return;
      hits.current.set(key, b);
      mask.set(key, tag);
    });
    for (const [key, b] of hits.current) {
      const x = (b.x - x0) * scale,
        z = (b.z - z0) * scale;
      ctx.fillStyle = colors[mask.get(key)!]!;
      ctx.fillRect(x, z, scale - (scale > 6 ? 1 : 0), scale - (scale > 6 ? 1 : 0));
      if (picked?.index === b.index) {
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = Math.max(1, scale * 0.08);
        ctx.strokeRect(x + scale * 0.08, z + scale * 0.08, scale * 0.84, scale * 0.84);
      }
      const seed = seeds.findIndex((p) => b.at.every((n, k) => p[k] === n));
      if (seed >= 0) {
        ctx.fillStyle = '#14171b';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = 'bold ' + Math.max(9, Math.round(scale * 0.48)) + 'px sans-serif';
        ctx.fillText(seed ? 'B' : 'A', x + scale / 2, z + scale / 2);
      }
    }
  }, [src, owners, blocks, layer, picked, isolated, side, seeds, scale, w, d, x0, z0]);
  function hit(e: React.MouseEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.floor(((e.clientX - rect.left) * w) / rect.width);
    const z = Math.floor(((e.clientY - rect.top) * d) / rect.height);
    return hits.current.get(z * w + x);
  }
  return (
    <div className="ex-map">
      <div className="ex-map-head">
        <span>北 ↑　X 向东 · Z 向南</span>
        <output>{(hover ?? picked)?.at.join(', ') ?? '点击实心格设置种子或修正归属'}</output>
      </div>
      <div className="ex-grid">
        <canvas
          ref={canvas}
          style={{ '--plan-ratio': w / d } as React.CSSProperties}
          width={w * scale}
          height={d * scale}
          aria-label="分栋俯视图"
          onMouseMove={(e) => setHover(hit(e))}
          onMouseLeave={() => setHover(undefined)}
          onClick={(e) => {
            const block = hit(e);
            if (block) onPick(block);
          }}
        />
      </div>
      <div className="ex-legend">
        {['待核', 'A 栋', 'B 栋', '共享', '排除'].map((name, i) => (
          <span key={name}>
            <i style={{ background: colors[i] }} />
            {name}
          </span>
        ))}
      </div>
      <div className="ex-state" title={(hover ?? picked)?.state}>
        {(hover ?? picked)?.state ??
          '透明位置为空气或未选区域。俯视显示各列最上层，切换切片可检查下层。'}
      </div>
    </div>
  );
}
