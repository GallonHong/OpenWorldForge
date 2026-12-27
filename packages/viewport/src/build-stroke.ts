import * as T from 'three';
import { getInputSettings, slotActions } from './input-settings';
import type { XYZ } from '@owf/client';
import type { buildVoxels, BlockHit } from './voxels';
import { interpolateLine3 } from '../../client/src/free-build/gesture';
import {
  I32_MIN,
  I32_MAX,
  isInsideBounds,
  type WritableBounds,
} from '../../client/src/project-templates';

type Axis = 0 | 1 | 2;
type Mode = 'place' | 'erase';
export type BuildStroke = { mode: Mode; axis: Axis; samples: XYZ[] };
export interface BuildEvents {
  onBuildSlot?: (index: number) => void;
  onBuildRotate?: () => void;
  onBuildStroke?: (stroke: BuildStroke) => void;
  onBuildStart?: (mode: Mode) => void;
  onBuildSample?: (at: XYZ) => void;
  onBuildHover?: (at: XYZ | null, mode: Mode) => void;
  onBuildError?: (message: string) => void;
}
type Target = { at: XYZ; hit?: BlockHit };
type Lock = { at: XYZ; axis: Axis; offset: number };

export function buildTarget(target: Target | null, mode: Mode): Lock | null {
  if (!target || (!target.hit && mode === 'erase')) return null;
  const at: XYZ = [...target.at];
  const face = target.hit?.face;
  const axis = (face === undefined ? 1 : face >> 1) as Axis;
  const positive = face === undefined || face % 2 === 1;
  if (mode === 'place' && target.hit) at[axis] += positive ? 1 : -1;
  // The adjoining cell's near side and the erased cell's exposed side share a plane.
  return { at, axis, offset: Number(mode === 'erase' ? positive : !positive) };
}

// Translate into the start cell before intersection, preserving sub-cell accuracy at i32 limits.
export function lockedCell(ray: T.Ray, anchor: T.Vector3, lock: Lock): XYZ | null {
  const { axis, at, offset } = lock;
  const direction = ray.direction.getComponent(axis);
  if (Math.abs(direction) < 1e-6) return null;
  const local = ray.origin.clone().sub(new T.Vector3(...at).sub(anchor));
  const t = (offset - local.getComponent(axis)) / direction;
  if (!Number.isFinite(t) || t <= 0) return null;
  const delta = local.addScaledVector(ray.direction, t).floor();
  delta.setComponent(axis, 0);
  return delta.add(new T.Vector3(...at)).toArray();
}

const limit = 65_536;
function valid(at: XYZ, bounds?: WritableBounds) {
  return (
    at.every((n) => Number.isInteger(n) && n >= I32_MIN && n <= I32_MAX) &&
    (!bounds || isInsideBounds(at, bounds))
  );
}

// The instanced overlay is display-only and never joins the pickable voxel batches.
function preview(scene: T.Scene) {
  const geometry = new T.BoxGeometry(0.965, 0.965, 0.965);
  const material = new T.MeshBasicMaterial({
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
    depthTest: false,
  });
  const outline = new T.Box3Helper(new T.Box3(), 0xffffff);
  (outline.material as T.LineBasicMaterial).depthTest = false;
  outline.renderOrder = 11;
  outline.visible = false;
  scene.add(outline);
  let cells: T.InstancedMesh | undefined;
  const matrix = new T.Matrix4();
  const keys = new Set<string>();
  function clear() {
    keys.clear();
    if (cells) cells.count = 0;
    outline.visible = false;
  }
  return {
    clear,
    append(points: readonly (readonly [number, number, number])[], mode: Mode, anchor: T.Vector3) {
      material.color.setHex(mode === 'place' ? 0x41e9da : 0xff5364);
      for (const point of points) {
        const key = point.join(',');
        if (keys.has(key)) continue;
        if (!cells || cells.count === cells.instanceMatrix.count) {
          const next = new T.InstancedMesh(geometry, material, Math.max(16, keys.size * 2));
          next.count = keys.size;
          next.frustumCulled = false;
          next.renderOrder = 10;
          if (cells) {
            next.instanceMatrix.array.set(cells.instanceMatrix.array);
            scene.remove(cells);
            cells.dispose();
          }
          cells = next;
          scene.add(cells);
        }
        keys.add(key);
        matrix.makeTranslation(
          point[0] - anchor.x + 0.5,
          point[1] - anchor.y + 0.5,
          point[2] - anchor.z + 0.5,
        );
        cells.setMatrixAt(cells.count++, matrix);
      }
      if (cells) cells.instanceMatrix.needsUpdate = true;
      const last = points.at(-1)!;
      outline.box.min.fromArray(last).sub(anchor);
      outline.box.max.copy(outline.box.min).addScalar(1);
      outline.visible = true;
    },
    dispose() {
      scene.remove(outline);
      outline.dispose();
      if (cells) {
        scene.remove(cells);
        cells.dispose();
      }
      geometry.dispose();
      material.dispose();
    },
  };
}

type Dependencies = {
  scene: T.Scene;
  canvas: HTMLCanvasElement;
  events: BuildEvents;
  cast: (e: Pick<PointerEvent, 'clientX' | 'clientY'>) => boolean;
  aiming: () => boolean;
  orbiting: () => boolean;
  raycaster: T.Raycaster;
  render: () => void;
  bounds: () => WritableBounds | undefined;
  world: () => ReturnType<typeof buildVoxels> | undefined;
};

export function attachBuild({
  scene,
  canvas,
  events,
  cast,
  raycaster,
  render,
  world,
  aiming,
  orbiting,
  bounds,
}: Dependencies) {
  let enabled = false;
  let action: Mode = 'place';
  let last: Pick<PointerEvent, 'clientX' | 'clientY'> | undefined;
  function primary(e: PointerEvent): Mode {
    const { primary, eraseModifier = 'Shift' } = getInputSettings();
    const erase = eraseModifier === 'Shift' ? e.shiftKey && !aiming() : e.ctrlKey || e.metaKey;
    return primary === 'tool' ? (erase ? 'erase' : action) : primary;
  }
  function sampleBlock(at: Pick<PointerEvent, 'clientX' | 'clientY'>) {
    const hit = cast(at) ? world()?.pick(raycaster) : null;
    if (hit) events.onBuildSample?.(hit.at);
    else events.onBuildError?.('请指向已有方块取样');
  }
  function shortcut(code: string) {
    if (!enabled || !world()) return false;
    const { keys } = getInputSettings();
    const slot = slotActions.findIndex((a) => keys[a] === code);
    if (code === keys.rotate) events.onBuildRotate?.();
    else if (slot !== -1) events.onBuildSlot?.(slot);
    else if (code === keys.sample) {
      if (last || aiming()) sampleBlock(last ?? { clientX: 0, clientY: 0 });
      else events.onBuildError?.('请先指向要取样的方块');
    } else return false;
    return true;
  }
  function tap(e: PointerEvent) {
    const { secondary: mode, menuModifier = 'Ctrl' } = getInputSettings();
    if (
      !enabled ||
      mode === 'menu' ||
      (menuModifier === 'Ctrl' ? e.ctrlKey || e.metaKey : e.altKey)
    )
      return false;
    if (e.ctrlKey || e.metaKey || e.altKey) return true;
    if (!world()) return true;
    const locked = show(e, mode);
    cancel();
    if (locked) {
      events.onBuildStart?.(mode);
      events.onBuildStroke?.({ mode, axis: locked.axis, samples: [locked.at] });
    }
    return true;
  }
  let active:
    | (BuildStroke & {
        pointer: number;
        lock: Lock;
        remaining: number;
        min: XYZ;
        max: XYZ;
        x: number;
        y: number;
      })
    | undefined;
  let middle: { pointer: number; x: number; y: number; moved: boolean } | undefined;
  let hover = '';
  const overlay = preview(scene);
  function notify(at: XYZ | null, mode: Mode) {
    const key = at ? mode + at.join(',') : '';
    if (key === hover) return;
    hover = key;
    events.onBuildHover?.(at, mode);
  }
  function cancel() {
    const pointer = active?.pointer;
    const pending = !!active || !!middle;
    active = middle = undefined;
    if (pointer !== undefined && canvas.hasPointerCapture(pointer))
      canvas.releasePointerCapture(pointer);
    if (hover || pending) {
      overlay.clear();
      notify(null, 'place');
      render();
    }
    return pending;
  }
  function fail(reason: string) {
    cancel();
    events.onBuildError?.(reason);
  }
  function show(e: PointerEvent, mode = primary(e)) {
    const v = world();
    const lock = v && cast(e) ? buildTarget(v.target(raycaster), mode) : null;
    if (!lock || !v || !valid(lock.at, bounds())) {
      cancel();
      if (e.type === 'pointerdown' || e.type === 'pointerup')
        events.onBuildError?.(
          lock
            ? '坐标超出可写范围'
            : mode === 'erase'
              ? '请选择要删除的方块'
              : '请指向方块表面或工作平面',
        );
      return;
    }
    if (hover !== mode + lock.at.join(',')) {
      overlay.clear();
      overlay.append([lock.at], mode, v.anchor);
      notify(lock.at, mode);
      render();
    }
    return lock;
  }
  function begin(e: PointerEvent) {
    if (!enabled || !e.isPrimary || orbiting() || (e.altKey && e.button === 0)) return;
    last = e;
    if (e.button !== 0) {
      cancel();
      if (e.button === 1 && world()) {
        middle = { pointer: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
        e.preventDefault(); // Leave OrbitControls in charge of capture and panning.
      }
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.buttons !== 1 || active || middle || !world()) return;
    const lock = show(e);
    if (!lock) return;
    canvas.focus({ preventScroll: true });
    if ((canvas.ownerDocument ?? document).pointerLockElement !== canvas)
      canvas.setPointerCapture(e.pointerId);
    const mode = primary(e);
    active = {
      mode,
      axis: lock.axis,
      samples: [lock.at],
      lock,
      remaining: 2_097_152,
      pointer: e.pointerId,
      min: [...lock.at],
      max: [...lock.at],
      x: e.clientX,
      y: e.clientY,
    };
    events.onBuildStart?.(mode);
  }
  function sample(e: PointerEvent) {
    const s = active,
      v = world();
    if (!s || !v || !cast(e)) return false;
    if (!aiming() && e.clientX === s.x && e.clientY === s.y) return true;
    const at = lockedCell(raycaster.ray, v.anchor, s.lock);
    if (!at || !valid(at, bounds())) {
      fail('笔划超出可写范围，已取消整笔');
      return false;
    }
    s.x = e.clientX;
    s.y = e.clientY;
    const prev = s.samples.at(-1)!;
    if (at.every((n, i) => n === prev[i])) return true;
    let volume = 1;
    for (let i = 0; i < 3; i++) {
      s.min[i] = Math.min(s.min[i]!, at[i]!);
      s.max[i] = Math.max(s.max[i]!, at[i]!);
      volume *= s.max[i]! - s.min[i]! + 1;
    }
    if (volume > limit || s.samples.length >= limit) {
      fail('单笔最多 65,536 格，请缩小范围');
      return false;
    }
    s.remaining -= 1 + Math.max(...at.map((n, i) => Math.abs(n - prev[i]!)));
    if (s.remaining < 0) {
      fail('笔划插值超过工作预算，请缩短拖动路径');
      return false;
    }
    s.samples.push(at);
    overlay.append(interpolateLine3(prev, at), s.mode, v.anchor);
    notify(at, s.mode);
    render();
    return true;
  }
  function move(e: PointerEvent) {
    if (!enabled || !e.isPrimary || orbiting()) return;
    last = e;
    if (middle && middle.pointer === e.pointerId) {
      middle.moved ||= Math.hypot(e.clientX - middle.x, e.clientY - middle.y) > 4;
      if (!middle.moved) e.stopImmediatePropagation();
      return;
    }
    if (active && active.pointer === e.pointerId) {
      if (e.buttons !== 1 || !sample(e)) cancel();
      return;
    }
    if (!active && !middle) {
      if (e.buttons === 0) show(e);
      else cancel();
    }
  }
  function finish(e: PointerEvent) {
    if (middle && middle.pointer === e.pointerId) {
      const click =
        e.button === 1 &&
        !middle.moved &&
        Math.hypot(e.clientX - middle.x, e.clientY - middle.y) <= 4;
      middle = undefined;
      if (click) sampleBlock(e);
      return;
    }
    if (!active || active.pointer !== e.pointerId) return;
    e.stopImmediatePropagation();
    const stroke = active;
    const commit = e.button === 0 && e.buttons === 0 && sample(e);
    cancel();
    if (commit)
      events.onBuildStroke?.({ mode: stroke.mode, samples: stroke.samples, axis: stroke.axis });
  }
  const abort = new AbortController();
  const opts = { capture: true, signal: abort.signal };
  canvas.addEventListener('pointerdown', begin, opts);
  canvas.addEventListener('pointermove', move, opts);
  canvas.addEventListener('pointerup', finish, opts);
  canvas.addEventListener(
    'pointerleave',
    () => {
      last = undefined;
      if (!active && !middle) cancel();
    },
    opts,
  );
  for (const type of ['pointercancel', 'lostpointercapture', 'blur', 'wheel'])
    canvas.addEventListener(type, cancel, opts);

  return {
    cancel,
    tap,
    shortcut,
    setAction(mode: Mode) {
      if (action !== mode) cancel();
      action = mode;
    },
    get enabled() {
      return enabled;
    },
    setEnabled(value: boolean) {
      if (value !== enabled) cancel();
      enabled = value;
    },
    dispose() {
      cancel();
      abort.abort();
      overlay.dispose();
    },
  };
}
