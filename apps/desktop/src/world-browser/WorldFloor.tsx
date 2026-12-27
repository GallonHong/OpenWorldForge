import { useLayoutEffect, useRef, useState } from 'react';
import type { CameraFrame, createViewport } from '@owf/viewport';
import type { Slice, VoxelPreview } from '@owf/client';
import { followLayer } from './scene-navigation';

type Display = 'auto' | 'surface' | 'cut';
type Params = {
  data?: VoxelPreview;
  viewer: ReturnType<typeof createViewport> | null;
  slice?: Slice;
  disabled: boolean;
  onSlice: (slice?: Slice) => void;
  session: number;
};

export function cameraLayer(frame: CameraFrame, world: VoxelPreview, current?: number) {
  const project = world.edit?.worldProject;
  if (!project || !world.skyline || frame.view !== 'perspective') return current;
  const [cx, cz] = project.center;
  const [x, y, z] = frame.eye;
  const dx = Math.floor(x) - (cx - 1) * 16,
    dz = Math.floor(z) - (cz - 1) * 16;
  if (dx < 0 || dx >= 48 || dz < 0 || dz >= 48) return current;
  const open = world.skyline[dx + dz * 48];
  if (open === undefined || open === 2147483647) return current;
  const next = followLayer(current, y, open);
  if (next === undefined) return;
  const [low, high] = project.height;
  // Use an overlapping band when moving inside a building or into caves.
  return Math.min(high, Math.max(low + 1, next));
}

export function useWorldFloor(params: Params) {
  const [mode, setMode] = useState<Display>('auto');
  const [pin, setPin] = useState(false);
  const latest = useRef(params);
  latest.current = params;
  const travel = useRef(false);
  const rejected = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    setMode('auto');
    setPin(false);
    travel.current = false;
    rejected.current = undefined;
  }, [params.session]);
  function follow(frame: CameraFrame) {
    const { data, disabled, onSlice, slice } = latest.current;
    if (!data?.edit?.worldProject || disabled || mode !== 'auto' || !travel.current) return;
    const top = cameraLayer(frame, data, slice?.[1]);
    if (top === slice?.[1]) {
      rejected.current = undefined;
      return;
    }
    const key = [...data.edit.worldProject.center, top, data.edit.revision].join('/');
    if (rejected.current === key) return;
    rejected.current = key;
    onSlice(top === undefined ? undefined : [top - 23, top]);
  }
  useLayoutEffect(() => {
    if (!params.disabled && params.viewer) follow(params.viewer.cameraFrame());
  }, [params.data?.edit?.token, params.disabled, mode]);
  function clip(slice?: Slice) {
    setMode(slice ? 'cut' : 'surface');
    params.onSlice(slice);
  }
  function change(next: Display) {
    const { data, viewer, slice } = latest.current;
    if (!data || !viewer) return;
    setMode(next);
    rejected.current = undefined;
    if (next === 'surface' && slice) params.onSlice();
    if (next === 'auto') travel.current = true;
    if (next === 'cut' && !slice) {
      const center = viewer.cameraFrame().target;
      const top = Math.min(data.max[1], Math.max(data.min[1], Math.floor(center[1]) + 2));
      params.onSlice([top - 23, top]);
    }
  }
  const controls = (
    <div className="editor-floor">
      <select
        aria-label="楼层显示"
        value={mode}
        disabled={params.disabled}
        onChange={(e) => change(e.target.value as Display)}
      >
        <option value="auto">{params.slice ? '自动 · 室内与地下' : '自动 · 地表'}</option>
        <option value="surface">只看地表</option>
        <option value="cut">手动剖切</option>
      </select>
      {mode === 'cut' && params.slice && (
        <label>
          顶部 Y
          <input
            aria-label="剖切顶部 Y"
            type="number"
            value={params.slice[1]}
            disabled={params.disabled}
            onChange={(e) => {
              const y = e.target.valueAsNumber;
              if (Number.isInteger(y) && Math.abs(y) <= 2048) params.onSlice([y - 23, y]);
            }}
          />
        </label>
      )}
      <button
        type="button"
        aria-pressed={pin}
        title="固定当前精细区域，飞远时仅观察远景"
        onClick={() => setPin(!pin)}
      >
        {pin ? '恢复跟随' : '固定区域'}
      </button>
    </div>
  );
  return { pin, travel, clip, controls, follow };
}
