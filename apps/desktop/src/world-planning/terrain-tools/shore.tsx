import { useState } from 'react';
import { ArrowUpFromLine, ChevronLeft, ChevronRight } from 'lucide-react';
import { Property, ToolButton } from '@owf/ui';
import { Integer } from '../region-controls';
import type { GridPoint, PlanPreview, PlanRegion } from '../types';
import { coords, extendLake, riskAt, slot } from './model';

export function ShoreControls({
  regions,
  active,
  change,
}: {
  regions: PlanRegion[];
  active?: PlanRegion;
  change: (lake: PlanRegion) => void;
}) {
  const [target, setTarget] = useState<number>();
  const lakes = regions.filter((r) => r.kind === 'lake');
  const lake =
    lakes.find((l) => l.id === target) ?? lakes.find((l) => l.id === active?.id) ?? lakes[0];
  if (!lake) return <p>圈选湖区后可在此调整水位和北岸。</p>;
  const extended = extendLake(lake);
  const north = Math.min(...lake.outer.map((p) => p[1]));
  return (
    <>
      <Property label="调整湖区">
        <select
          aria-label="调整湖区"
          value={lake.id}
          onChange={(e) => setTarget(Number(e.target.value))}
        >
          {lakes.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
              {l.enabled ? '' : '（已停用）'}
            </option>
          ))}
        </select>
      </Property>
      <Integer
        label="湖面高度 Y"
        min={40}
        max={120}
        value={lake.level}
        update={(level) => change({ ...lake, level })}
      />
      <div className="tn-row">
        <ToolButton
          label="向北扩湖 8 格"
          icon={ArrowUpFromLine}
          disabled={!extended}
          onClick={() => extended && change(extended)}
          title="固定南岸，拉伸当前湖区及孔洞，再检查新岸线。可撤销。"
        />
        <span data-north={north}>北界 Z {north}</span>
      </div>
      {!extended && (
        <p>
          {lake.enabled
            ? '北侧没有足够空间，请调整湖区轮廓。'
            : '此湖区已停用，请先在区域规划中启用。'}
        </p>
      )}
    </>
  );
}

export function ShoreRisk({ preview, picked }: { preview: PlanPreview; picked?: GridPoint }) {
  const [cursor, setCursor] = useState<number>();
  const risks = preview.nature?.risks ?? preview.columns.flatMap((c, i) => (c[4] ? [i] : []));
  if (!risks.length) return null;
  const fromMap = picked ? risks.indexOf(slot(picked)) : -1;
  const n = Math.min(cursor ?? Math.max(0, fromMap), risks.length - 1);
  const i = risks[n]!,
    [x, z] = coords(i);
  return (
    <div className="tn-risk" data-risk-count={risks.length} data-risk-index={i}>
      <div className="tn-row">
        <span className="wp-warning">
          岸线风险 {n + 1} / {risks.length}
        </span>
        <ToolButton
          compact
          icon={ChevronLeft}
          label="上一处岸线风险"
          disabled={n === 0}
          onClick={() => setCursor(n - 1)}
        />
        <ToolButton
          compact
          icon={ChevronRight}
          label="下一处岸线风险"
          disabled={n === risks.length - 1}
          onClick={() => setCursor(n + 1)}
        />
      </div>
      <b>
        X {x} Z {z}
      </b>{' '}
      · {riskAt(preview, i)} 调整湖岸或水位后才能创建副本。
    </div>
  );
}
