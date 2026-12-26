import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { rotateBuildMaterial } from '../../../../packages/client/src/free-build/output';
import {
  canonicalIdentityKey,
  recordForEntry,
  type EditAction,
  type EditStatus,
  type MaterialSelectionRecord,
} from '@owf/client';
import type { BuildEvents, createViewport } from '@owf/viewport';
import type { MaterialTools } from '../Materials';
import { brushes } from '../EditPanel';

type Viewer = ReturnType<typeof createViewport>;
type Material = MaterialSelectionRecord;
export function useBuild(
  viewer: RefObject<Viewer | null>,
  edit: EditStatus | undefined,
  materials: MaterialTools,
  blocked: boolean,
  run: (action: EditAction) => Promise<void>,
  error: (text: string) => void,
  notice: (text: string) => void,
) {
  const [active, setActive] = useState(false);
  const [status, setStatus] = useState('');
  const start = useRef<{ revision: number; token: number; material: Material | null } | null>(null);
  const enabled = active && !!edit && !blocked;
  const slots = materials.hotbar.slots;
  const preset = brushes[materials.preset]?.[1];
  const access = materials.access;
  const entry = preset && access?.catalog.byPlatformId[access.platform].get(preset.id);
  function defaultRecord() {
    if (!entry || !access?.capabilities.get(entry.id)?.canPlace) return null;
    const record = recordForEntry(entry);
    return { ...record, properties: { ...record.properties, ...preset?.properties } };
  }
  const current = materials.current ?? defaultRecord();
  const activeSlot = slots.findIndex(
    (r) => r && current && canonicalIdentityKey(r) === canonicalIdentityKey(current),
  );
  const latest = useRef<BuildEvents>({});
  const events = useRef<BuildEvents>({
    onBuildStart: (mode) => latest.current.onBuildStart?.(mode),
    onBuildSample: (at) => latest.current.onBuildSample?.(at),
    onBuildStroke: (s) => latest.current.onBuildStroke?.(s),
    onBuildHover: (at, mode) => latest.current.onBuildHover?.(at, mode),
    onBuildError: (message) => latest.current.onBuildError?.(message),
  });
  const rotation = useRef(0);
  useLayoutEffect(() => {
    latest.current = {
      onBuildStart: () => {
        error('');
        start.current =
          enabled && edit
            ? { token: edit.token, revision: edit.revision, material: current }
            : null;
      },
      onBuildSample: (at) => {
        if (enabled) void materials.sample(at);
      },
      onBuildHover: (at, mode) =>
        setStatus(at ? (mode === 'place' ? '放置 ' : '擦除 ') + at.join(', ') : ''),
      onBuildError: error,
      onBuildStroke: (stroke) => {
        const base = start.current;
        start.current = null;
        if (!enabled || !edit || !base || base.token !== edit.token) {
          error('工程已切换，请重新起笔');
          return;
        }
        if (stroke.mode === 'place' && !base.material) {
          error('请先在方块库选择当前平台可放置的方块');
          return;
        }
        void run({
          action: 'build',
          stroke: {
            ...stroke,
            revision: base.revision,
            material: stroke.mode === 'place' ? (base.material ?? undefined) : undefined,
          },
        });
      },
    };
  });
  useLayoutEffect(() => {
    viewer.current?.setBuildMode(enabled);
    if (!enabled) {
      start.current = null;
      rotation.current++;
      setStatus('');
    }
  }, [enabled, viewer]);
  function stop() {
    viewer.current?.cancelBuildStroke();
    setActive(false);
    rotation.current++;
  }
  function slot(index: number) {
    if (!enabled) return;
    viewer.current?.cancelBuildStroke();
    rotation.current++;
    const r = slots[index];
    if (!r) {
      notice('槽 ' + (index + 1) + ' 为空，请在方块库分配材质');
      return;
    }
    error('');
    materials.choose(r);
    notice('快捷槽 ' + (index + 1) + ' · ' + r.id);
  }
  async function rotate() {
    if (!enabled || !current || !edit) return;
    viewer.current?.cancelBuildStroke();
    const generation = ++rotation.current;
    try {
      const next = await rotateBuildMaterial(edit.token, current);
      if (generation === rotation.current) {
        materials.choose(next);
        notice('已顺时针旋转 90°');
        error('');
      }
    } catch (e) {
      if (generation === rotation.current) notice(String(e));
    }
  }
  return {
    active,
    start: () => setActive(true),
    stop,
    activeSlot,
    current,
    slots,
    slot,
    rotate,
    status,
    events: events.current,
  };
}
