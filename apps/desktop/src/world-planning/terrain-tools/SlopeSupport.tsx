import { useLayoutEffect, useState } from 'react';
import type { TerrainPanelProps } from '../../TerrainPanel';
import { Foldout, ToolButton } from '@owf/ui';
import { Footprints } from 'lucide-react';

export function SlopeSupport({
  capture,
  action,
  disabled,
}: {
  capture: TerrainPanelProps['capture'];
  action: TerrainPanelProps['onAction'];
  disabled: boolean;
}) {
  const [armed, arm] = useState(false);
  useLayoutEffect(() => {
    if (!capture || !armed) return;
    capture.current = (stroke) => {
      if (!disabled) {
        const [x, z] = stroke.start,
          [u, v] = stroke.end;
        // Axis-aligned steps. Use the dominant axis of the drag and echo
        // the proposed alignment in the authoritative preview.
        const to: [number, number] = Math.abs(u - x) >= Math.abs(v - z) ? [u, z] : [x, v];
        arm(false);
        action({ op: 'supports', from: stroke.start, to });
      }
      return true;
    };
    Object.assign(capture.current, { openPath: true });
    return () => {
      capture.current = null;
    };
  }, [capture, armed, disabled, action]);
  return (
    <Foldout label="坡面衔接">
      <ToolButton
        icon={Footprints}
        label={armed ? '返回雕刻' : '预览挡土墙和台阶'}
        disabled={disabled}
        active={armed}
        onClick={() => arm(!armed)}
      />
      <p className="terrain-hint">
        {armed
          ? '在视口从坡脚拖到坡顶，按主方向取直线。松手生成建议，确认后才施工。'
          : '预留三格宽和两格高的通道，坡脚与坡顶各保留一格平台。'}
      </p>
    </Foldout>
  );
}
