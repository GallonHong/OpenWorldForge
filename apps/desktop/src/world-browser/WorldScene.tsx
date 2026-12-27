import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, LockKeyhole, ScanEye, Undo2 } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import { createViewport, type BlockHit, type View } from '@owf/viewport';
import type { XYZ } from '@owf/client';
import type { BrowserView } from '../../../../packages/client/src/world-browser/desktop';
import type { SurfaceAtlas } from '../../../../packages/client/src/world-browser/surface-atlas';
import { worldBlockLabel } from './overview';
import { useWorldHorizon, HorizonControls } from './WorldHorizon';
import type { MapEntry } from './WorldBrowserWorkbench';
import type { ExtractionControls } from './WorldExtraction';
import {
  advance,
  column,
  focusPoint,
  followLayer,
  movedPose,
  needsWindow,
} from './scene-navigation';
import './world-scene.css';

type Viewer = ReturnType<typeof createViewport>;
type Props = {
  view: BrowserView;
  busy: boolean;
  entry?: MapEntry;
  atlas?: SurfaceAtlas;
  atlasCount?: number;
  extraction?: ExtractionControls;
  onNavigate?: (x: number, z: number, meshY?: number) => void;
  onMap?: (x: number, z: number) => void;
};
type Intent = {
  center: [number, number];
  meshY?: number;
  lock: boolean;
  step?: XYZ;
  cursor?: [number, number];
};
const boundary = 29_999_984;
const bounded = (n: number) => Math.max(-boundary, Math.min(boundary, Math.floor(n)));
const views = { top: '俯视', iso: '等轴', perspective: '透视' } as const;

function orient(viewer: Viewer, kind: View, at: XYZ) {
  viewer.setView(kind);
  const pose = viewer.capture();
  const { origin } = viewer.worldFrame();
  const shift = at.map((n, i) => n - origin[i]! - pose.target[i]!) as XYZ;
  const next = movedPose(pose, shift);
  if (kind === 'perspective') {
    // Begin inside the 3x3 neighbourhood so flight moves naturally into the next one.
    next.position = [next.target[0] + 6, next.target[1] + 5, next.target[2] + 10];
  }
  viewer.restore(next);
}

export function WorldScene(props: Props) {
  const { view, busy, entry, extraction, onMap, onNavigate } = props;
  const latest = useRef(props);
  latest.current = props;
  const ref = useRef<HTMLCanvasElement>(null);
  const editor = useRef<Viewer | null>(null);
  const intent = useRef<Intent | undefined>(undefined);
  const [hit, setHit] = useState<BlockHit | null>(null);
  const [failure, setFailure] = useState('');
  const [ready, setReady] = useState<BrowserView>();
  const [angle, setAngle] = useState<View>('top');
  const [locked, setLocked] = useState(false);
  const manual = useRef(false);
  const [height, setHeight] = useState('64');
  const [flying, setFlying] = useState(false);
  const travel = useRef(false);
  const auto = useRef(false);
  const lastFailure = useRef('');
  const { center, preview, meshY } = view;
  const [x, z] = center;
  const horizon = useWorldHorizon(editor.current, ready, props.atlas, ready === view);
  const count = horizon.stats.middle + horizon.stats.far;
  const sentinel = meshY === undefined ? 'surface' : locked ? 'locked' : 'follow';
  function request(next: Intent) {
    const { busy, onNavigate } = latest.current;
    if (busy || !onNavigate || intent.current) return;
    intent.current = next;
    onNavigate(...next.center, next.meshY);
  }
  function focus(viewer: Viewer) {
    const at = focusPoint(viewer.capture(), viewer.worldFrame().origin, travel.current);
    return [bounded(at[0]), bounded(at[2])] as [number, number];
  }
  useLayoutEffect(() => {
    const canvas = ref.current!;
    let frame = 0;
    let flight = false;
    let down: [number, number] | undefined;
    let suppress = false;
    let last = 0;
    let timer = 0;
    function inspect() {
      frame = 0;
      const viewer = editor.current;
      const { view, busy, extraction } = latest.current;
      if (!viewer || !auto.current || busy || intent.current || extraction?.selection) return;
      const now = performance.now();
      if (now - last < 100) {
        window.clearTimeout(timer);
        timer = window.setTimeout(schedule, 105 - (now - last));
        return;
      }
      last = now;
      const pose = viewer.capture();
      const at = focusPoint(pose, viewer.worldFrame().origin, travel.current);
      const next: [number, number] = [bounded(at[0]), bounded(at[2])];
      const slide = needsWindow(next, view.center);
      const cameraY =
        manual.current || !travel.current || pose.view !== 'perspective'
          ? view.meshY
          : followLayer(view.meshY, at[1], column(view, next).openY);
      if (!slide && cameraY === view.meshY) {
        lastFailure.current = '';
        return;
      }
      const center = slide ? next : view.center;
      if (lastFailure.current === [...center, cameraY].join('/')) return;
      request({ center, meshY: cameraY, lock: manual.current });
    }
    function schedule() {
      if (!frame && !suppress && auto.current) frame = requestAnimationFrame(inspect);
    }
    function start(e: PointerEvent) {
      down = e.button === 0 ? [e.clientX, e.clientY] : undefined;
      if (e.button !== 2) travel.current = false;
      auto.current = true;
      lastFailure.current = '';
    }
    function navigateProxy(e: PointerEvent) {
      const viewer = editor.current;
      const { busy, extraction, view } = latest.current;
      if (
        !down ||
        !viewer ||
        busy ||
        flight ||
        extraction?.selection ||
        view.meshY !== undefined ||
        e.button !== 0 ||
        Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4
      )
        return;
      down = undefined;
      if (viewer.pickBlockAt(e.clientX, e.clientY)) return;
      const point = viewer.horizonPointAt(e.clientX, e.clientY);
      if (!point) return;
      const rect = canvas.getBoundingClientRect();
      auto.current = false;
      request({
        center: [bounded(point[0]), bounded(point[2])],
        lock: false,
        cursor: [(e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height],
      });
    }
    function wheel(e: WheelEvent) {
      const viewer = editor.current;
      const { busy, extraction, onMap } = latest.current;
      if (!viewer || busy || flight || extraction?.selection || !e.deltaY) return;
      if (
        onMap &&
        e.deltaY > 0 &&
        (viewer.worldFrame().pixelsPerBlock <= 16.01 || viewer.worldFrame().atZoomLimit) &&
        !manual.current
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        auto.current = false;
        onMap(...focus(viewer));
      }
    }
    try {
      const noop = () => {};
      const viewer = createViewport(canvas, {
        onBlock: setHit,
        onSelection: (box, gesture) => {
          const { busy, extraction } = latest.current;
          if (box && !busy && extraction?.selection)
            extraction.draw([box.min, box.max], gesture === 'subtract');
        },
        onPick: noop,
        onFlight: (active) => {
          flight = active;
          setFlying(active);
          if (active) {
            travel.current = true;
            auto.current = true;
            lastFailure.current = '';
          }
          schedule();
        },
        onRotate: schedule,
        onViewChange: setAngle,
        onSpeed: noop,
      });
      editor.current = viewer;
      viewer.showGrid(false);
      viewer.setDisplay('unlit');
      canvas.addEventListener('pointerdown', start, true);
      canvas.addEventListener('pointerup', navigateProxy);
      canvas.addEventListener('wheel', wheel, { capture: true, passive: false });
      return () => {
        suppress = true;
        editor.current = null;
        window.clearTimeout(timer);
        cancelAnimationFrame(frame);
        canvas.removeEventListener('wheel', wheel, true);
        canvas.removeEventListener('pointerdown', start, true);
        canvas.removeEventListener('pointerup', navigateProxy);
        viewer.dispose();
      };
    } catch (e) {
      setFailure('无法启动三维视口 · ' + String(e));
    }
  }, []);
  useLayoutEffect(() => {
    const viewer = editor.current,
      canvas = ref.current;
    if (!viewer || !canvas || !preview) return;
    const pending = intent.current;
    const continuing =
      pending && pending.center[0] === x && pending.center[1] === z && pending.meshY === meshY;
    intent.current = undefined;
    const top = column(view, center).top;
    try {
      setFailure('');
      lastFailure.current = '';
      if (!continuing) {
        auto.current = false;
        travel.current = false;
      }
      viewer.loadWorld(preview, continuing ? 'rebase' : false);
      manual.current = !!(continuing && pending.lock);
      setLocked(manual.current);
      setHeight(String(meshY ?? top ?? preview.max[1]));
      if (continuing) {
        if (pending.step) viewer.restore(movedPose(viewer.capture(), pending.step));
      } else {
        const target: XYZ = [entry?.x ?? x + 0.5, (top ?? preview.max[1]) + 1, entry?.z ?? z + 0.5];
        if (entry) viewer.alignMap(target, entry.scale, entry.u, entry.v);
        else orient(viewer, 'top', target);
        setAngle('top');
      }
      const rect = canvas.getBoundingClientRect();
      const u = continuing ? (pending.cursor?.[0] ?? 0.5) : (entry?.u ?? 0.5),
        v = continuing ? (pending.cursor?.[1] ?? 0.5) : (entry?.v ?? 0.5);
      const actual = viewer.pickBlockAt(rect.left + rect.width * u, rect.top + rect.height * v);
      if (actual) viewer.setSelection(null, null, actual);
      setHit(actual);
      setReady(view);
    } catch (e) {
      setFailure('无法显示当前窗口 · ' + String(e));
    }
  }, [view]);
  useLayoutEffect(() => {
    const viewer = editor.current;
    if (!viewer) return;
    if (!busy && intent.current) {
      const failed = intent.current;
      lastFailure.current = [...failed.center, failed.meshY].join('/');
      intent.current = undefined;
    }
    const bounds = extraction?.selection?.bounds;
    viewer.setBoxMode(!!bounds && !busy, extraction?.cutting ? 'subtract' : 'replace');
    viewer.setSelection(bounds ? { min: bounds[0], max: bounds[1] } : null);
  }, [view, busy, extraction?.selection, extraction?.cutting]);
  function selectView(kind: View) {
    const viewer = editor.current;
    if (!viewer) return;
    const at = focusPoint(viewer.capture(), viewer.worldFrame().origin, travel.current);
    travel.current = false;
    auto.current = false;
    orient(viewer, kind, at);
    setAngle(kind);
  }
  function step(direction: 1 | -1) {
    const viewer = editor.current;
    if (!viewer) return;
    const [nx, nz] = advance(center, viewer.capture(), direction);
    const next: [number, number] = [bounded(nx), bounded(nz)];
    auto.current = false;
    request({ center: next, meshY, lock: manual.current, step: [next[0] - x, 0, next[1] - z] });
  }
  const material = hit && preview?.palette[hit.state];
  const value = Number(height);
  const valid =
    height.trim() !== '' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
  function lock() {
    if (!valid || busy) return;
    if (meshY === value) {
      manual.current = true;
      setLocked(true);
      return;
    }
    request({ center, meshY: value, lock: true });
  }
  function resume() {
    const viewer = editor.current;
    if (!viewer) return;
    const at = focusPoint(viewer.capture(), viewer.worldFrame().origin, travel.current);
    const y = travel.current
      ? followLayer(undefined, at[1], column(view, focus(viewer)).openY)
      : undefined;
    if (meshY === y) {
      manual.current = false;
      setLocked(false);
      return;
    }
    request({ center, meshY: y, lock: false });
  }
  return (
    <div className="wb-stage">
      <canvas
        ref={ref}
        tabIndex={0}
        aria-label="只读世界三维视口"
        data-ready={ready === view && !busy && !failure}
        data-center={center.join(',')}
        data-layer={sentinel}
        data-horizon={count}
        data-mesh-y={meshY}
      />
      {failure && (
        <div className="wb-error" role="alert">
          {failure}
        </div>
      )}
      <div className="wb-scene-tools wb-surface-tools">
        <div className="wb-row">
          {(Object.keys(views) as (keyof typeof views)[]).map((k) => (
            <button
              key={k}
              aria-pressed={angle === k}
              disabled={busy}
              onClick={() => selectView(k)}
            >
              {views[k]}
            </button>
          ))}
          {onNavigate && (
            <>
              <ToolButton
                label="向后一区块"
                icon={ArrowDown}
                compact
                disabled={busy || !!extraction?.selection}
                onClick={() => step(-1)}
              />
              <ToolButton
                label="向前一区块"
                icon={ArrowUp}
                compact
                disabled={busy || !!extraction?.selection}
                onClick={() => step(1)}
              />
            </>
          )}
          {onMap && (
            <ToolButton
              label="回到地图"
              icon={Undo2}
              disabled={busy}
              onClick={() => editor.current && onMap(...focus(editor.current))}
            />
          )}
          <span data-world-pick="" aria-live="polite">
            {hit && material
              ? `X ${hit.at[0]} · Y ${hit.at[1]} · Z ${hit.at[2]}　${worldBlockLabel(material.id)}`
              : '未命中方块 · 点击可见面查看坐标'}
          </span>
        </div>
        {onNavigate && (
          <div className="wb-row">
            <span className="wb-height-mode" data-layer-mode={sentinel}>
              {locked ? '已锁定' : meshY === undefined ? '自动 · 地表' : '自动 · 局部'}
            </span>
            <label>
              Y 上限{' '}
              <input
                aria-label="锁定高度 Y"
                type="number"
                min={-2147483648}
                max={2147483647}
                value={height}
                disabled={busy}
                onChange={(e) => setHeight(e.target.value)}
                onKeyDown={(e) => {
                  if (!e.nativeEvent.isComposing && e.key === 'Enter') {
                    e.preventDefault();
                    lock();
                  }
                }}
              />
            </label>
            <ToolButton
              label="锁定高度"
              icon={LockKeyhole}
              title="只显示该高度及下方 23 格，不改变提取选区"
              disabled={!valid || busy}
              onClick={lock}
            />
            <ToolButton
              label="恢复自动"
              icon={ScanEye}
              disabled={busy || (!manual.current && meshY === undefined)}
              onClick={resume}
            />
            {!!count && <span title="点击远景加载该区块，按真实方块重新拾取">远景仅导航</span>}
            <span className="wb-height-hint">
              {flying
                ? 'WASD 飞行 · Q 降低 · E 升高'
                : meshY !== undefined
                  ? `显示 Y ${Math.max(-2147483648, meshY - 23)} 至 ${meshY}`
                  : extraction?.selection
                    ? '提取中 · 已暂停自动跨窗'
                    : '透视下按住右键飞行，进入地下自动换层'}
            </span>
          </div>
        )}
        <HorizonControls horizon={horizon} />
      </div>
    </div>
  );
}
