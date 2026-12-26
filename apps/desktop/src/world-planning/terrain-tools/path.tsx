import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  MapPin,
  Plus,
  Trash2,
  Undo2,
} from 'lucide-react';
import { Integer } from '../region-controls';
import { Property, ToolButton } from '@owf/ui';
import type { GridPoint, NaturePoint, PlanPreview, PlanSweep } from '@owf/client';
import { insertMidpoint, movePath, slot } from './model';

function Profile({ path, preview }: { path: PlanSweep; preview: PlanPreview }) {
  const samples = path.points.map(([x, y, z]) => ({
    ground: preview.columns[slot([x, z])]![0],
    y,
  }));
  const min = Math.min(...samples.flatMap((s) => [s.ground, s.y - path.radius])) - 2;
  const max = Math.max(...samples.flatMap((s) => [s.ground, s.y + path.radius])) + 2;
  const x = (i: number) => 16 + (i / (samples.length - 1)) * 224;
  const y = (v: number) => 60 - ((v - min) * 54) / (max - min);
  const coords = (key: 'y' | 'ground') =>
    samples.map((s, i) => [x(i), y(s[key])].join(',')).join(' ');
  return (
    <svg
      className="tn-profile"
      viewBox="0 0 256 72"
      role="img"
      aria-label="控制点地面与路径高度示意"
    >
      <polygon points={'16,66 ' + coords('ground') + ' 240,66'} fill="#526348" />
      <polyline points={coords('ground')} stroke="#b7d594" strokeWidth={1.5} fill="none" />
      <polyline
        points={coords('y')}
        stroke="#ffb46b"
        strokeWidth={Math.max(2, (path.radius * 2 * 54) / (max - min))}
        strokeLinecap="round"
        opacity={0.48}
        fill="none"
      />
      {samples.map((s, i) => (
        <circle key={i} cx={x(i)} cy={y(s.y)} r={3} fill="#ffb46b" />
      ))}
    </svg>
  );
}

const shifts = [
  ['西移一格', 0, -1, ArrowLeft],
  ['东移一格', 0, 1, ArrowRight],
  ['北移一格', 2, -1, ArrowUp],
  ['南移一格', 2, 1, ArrowDown],
] as const;
export function PathEditor({
  path,
  preview,
  picked,
  change,
}: {
  path: PlanSweep;
  preview?: PlanPreview;
  picked?: GridPoint;
  change: (s?: PlanSweep) => void;
}) {
  const patch = (p: Partial<PlanSweep>) => change({ ...path, ...p });
  const edit = (i: number, p: NaturePoint) =>
    patch({ points: path.points.map((v, j) => (i === j ? p : v)) });
  const shift = (axis: 0 | 1 | 2, step: number) => () => {
    const moved = movePath(path, axis, step);
    if (moved) change(moved);
  };
  const cut = path.mode === 'cut';
  const middle = insertMidpoint(path.points);
  return (
    <>
      <Property label="路径形状">
        <select
          aria-label="路径形状"
          value={path.curve}
          onChange={(e) => patch({ curve: e.target.value as PlanSweep['curve'] })}
        >
          <option value="smooth">平滑曲线</option>
          <option value="linear">折线</option>
        </select>
      </Property>
      <Integer
        label="半径"
        value={path.radius}
        min={1}
        max={8}
        update={(radius) => patch({ radius })}
      />
      {cut ? (
        <Integer
          label="垂直净空"
          value={path.clearance}
          min={1}
          max={16}
          update={(clearance) => patch({ clearance })}
        />
      ) : (
        <Property label="填筑方块">
          <select
            aria-label="填筑方块"
            value={path.material}
            onChange={(e) => patch({ material: e.target.value as PlanSweep['material'] })}
          >
            <option value="stone">石头</option>
            <option value="andesite">安山岩</option>
            <option value="dirt">泥土</option>
          </select>
        </Property>
      )}
      <div className="tn-row">
        <span>整条移动</span>
        {shifts.map(([label, axis, step, icon]) => (
          <ToolButton
            key={label}
            label={label}
            icon={icon}
            compact
            disabled={!movePath(path, axis, step)}
            onClick={shift(axis, step)}
          />
        ))}
        <button
          type="button"
          disabled={!movePath(path, 1, -1)}
          aria-label="路径下降一格"
          onClick={shift(1, -1)}
        >
          Y−
        </button>
        <button
          type="button"
          disabled={!movePath(path, 1, 1)}
          aria-label="路径升高一格"
          onClick={shift(1, 1)}
        >
          Y+
        </button>
      </div>
      {preview && <Profile path={path} preview={preview} />}
      <p>
        绿线为各控制点地面，橙线为路径高度示意。
        {cut ? '保留顶面和底板，穿入陡壁可形成洞口。' : '只填有地面支撑的空气。'}
      </p>
      <div className="tn-points">
        <div>
          <span>#</span>
          <span>X</span>
          <span>Y</span>
          <span>Z</span>
        </div>
        {path.points.map((point, i) => (
          <div key={i}>
            <span>{i + 1}</span>
            {([0, 1, 2] as const).map((axis) => (
              <input
                type="number"
                key={axis + '-' + point[axis]}
                aria-label={'控制点' + (i + 1) + 'XYZ'[axis]}
                min={axis === 1 ? -2048 : -64}
                max={axis === 1 ? 2048 : 63}
                required
                defaultValue={point[axis]}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' || e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.key === 'Escape') e.currentTarget.value = String(point[axis]);
                    e.currentTarget.blur();
                  }
                }}
                onBlur={(e) => {
                  const field = e.currentTarget;
                  if (!field.validity.valid) {
                    field.value = String(point[axis]);
                    return;
                  }
                  if (field.valueAsNumber !== point[axis]) {
                    const p: NaturePoint = [...point];
                    p[axis] = field.valueAsNumber;
                    edit(i, p);
                  }
                }}
              />
            ))}
            <ToolButton
              compact
              label={'控制点' + (i + 1) + '采用地图位置'}
              icon={MapPin}
              disabled={!picked}
              onClick={() => picked && edit(i, [picked[0], point[1], picked[1]])}
            />
            <ToolButton
              compact
              icon={Trash2}
              label={'移除控制点' + (i + 1)}
              disabled={path.points.length <= 2}
              onClick={() => patch({ points: path.points.filter((_, j) => j !== i) })}
            />
          </div>
        ))}
      </div>
      <div className="tn-row">
        <ToolButton
          icon={Plus}
          label="插入中点"
          disabled={!middle}
          onClick={() => middle && patch({ points: middle })}
        />
        <ToolButton icon={Undo2} label="恢复基底" onClick={() => change()} />
      </div>
      <p>
        {picked
          ? '已选 X ' + picked[0] + ' Z ' + picked[1] + '，点定位图标更新该控制点。'
          : '在地图选一列后，可用定位图标更新 X 与 Z。'}
      </p>
    </>
  );
}
