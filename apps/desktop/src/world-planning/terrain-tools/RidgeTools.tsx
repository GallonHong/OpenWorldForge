import { useLayoutEffect, useState } from 'react';
import { Foldout, Property } from '@owf/ui';
import type { TerrainStrokeEvent } from '@owf/viewport';
import type { TerrainObjectState } from '@owf/client';
import type { TerrainPanelProps } from '../../TerrainPanel';
import { ridgeIntent, type RidgeMode } from '../../../../../packages/client/src/terrain-handles';
import { SlopeSupport } from './SlopeSupport';

type Props = Pick<TerrainPanelProps, 'doc' | 'capture' | 'onAction' | 'radius' | 'falloff'> & {
  name: string;
  selected: TerrainObjectState | null;
  choose: (item: TerrainObjectState) => void;
  disabled: boolean;
};
const labels: Record<RidgeMode, string> = {
  draw: '画山脊',
  shift: '平移山体',
  endpoint: '移动端点',
  summit: '拉动山峰',
  foot: '拖动山脚',
};
const hints: Record<RidgeMode, string> = {
  draw: '沿山脊拖一条线，初始抬高 4 格。',
  shift: '沿移动方向拖动，附着笔触一起移动，固定笔触留在原地。',
  endpoint: '从靠近起点或终点的位置拖动，调整山脊走向。',
  summit: '向上拖动抬高，向下拖动降低。每 8 像素调整一格。',
  foot: '拖到希望的坡脚位置，坡宽取落点与山脊的最短距离。',
};
export function RidgeTools({
  doc,
  capture,
  selected,
  choose,
  onAction,
  radius,
  falloff,
  name,
  disabled,
}: Props) {
  const [mode, setMode] = useState<RidgeMode>();
  const active = selected ?? doc.objects.at(-1);
  const ready = active && !active.locked && !active.hidden && active.enabled;
  useLayoutEffect(() => {
    if (!mode || disabled || !capture) return;
    const terrainIntent = (s: TerrainStrokeEvent) =>
      ridgeIntent(mode, s, active, {
        radius,
        falloff,
        name: name.trim() || '山脊 ' + (doc.objects.length + 1),
      });
    capture.current = (s) => {
      setMode(undefined);
      onAction(terrainIntent(s));
      return true;
    };
    Object.assign(capture.current, {
      terrainIntent,
      openPath: true,
      handles: active && mode !== 'draw' ? [active.start, active.end] : undefined,
    });
    return () => {
      capture.current = null;
    };
  }, [mode, capture, active, onAction, radius, falloff, name, disabled, doc.objects.length]);
  return (
    <>
      <Foldout label="山脊控制">
        {active && (
          <>
            <Property label="当前山脊">
              <select
                className="terrain-input"
                aria-label="当前山脊"
                disabled={disabled}
                value={active.id}
                onChange={(event) => {
                  setMode(undefined);
                  const a = doc.objects.find((v) => v.id === +event.target.value);
                  if (a) choose(a);
                }}
              >
                {doc.objects.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Property>
            <p className="terrain-hint" data-ridge-id={active.id}>
              {active.start.join(' / ')} → {active.end.join(' / ')} · 坡宽 {active.radius} 格 ·{' '}
              {active.blend.mode === 'offset'
                ? '抬高 ' + active.blend.amount + ' 格'
                : 'target' in active.blend
                  ? '目标 Y ' + active.blend.target
                  : ''}
            </p>
          </>
        )}
        <div className="terrain-btn-row">
          {(Object.keys(labels) as RidgeMode[]).map((k) => (
            <button
              key={k}
              type="button"
              className="terrain-tool-chip"
              disabled={disabled || (!ready && k !== 'draw')}
              aria-pressed={mode === k}
              onClick={() => setMode(mode === k ? undefined : k)}
            >
              {labels[k]}
            </button>
          ))}
        </div>
        <p className="terrain-hint">
          {mode
            ? hints[mode] + ' 松手后预览，再应用或取消。'
            : active && !ready
              ? '请先解除锁定或启用该山脊。'
              : '选择操作后在视口拖动一次，再点同一操作可返回雕刻。'}
        </p>
      </Foldout>
      {!mode && <SlopeSupport capture={capture} action={onAction} disabled={disabled} />}
    </>
  );
}
