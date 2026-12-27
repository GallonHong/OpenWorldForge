import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { createViewport } from '@owf/viewport';
import { horizonBytesPerFace } from '../../../../packages/viewport/src/horizon';
import type { BrowserView } from '../../../../packages/client/src/world-browser/desktop';
import type { SurfaceAtlas } from '../../../../packages/client/src/world-browser/surface-atlas';
import {
  WorldMeshes,
  type HorizonEntry,
  type LayerCamera,
} from '../../../../packages/viewport/src/world-lod';
import './world-scene.css';
import { useCityExtent } from './useCityExtent';

type Viewer = ReturnType<typeof createViewport>;
type Options = { automatic: boolean; radius: number; budget: number };
const initial = {
  near: 0,
  middle: 0,
  far: 0,
  pending: 0,
  missing: 0,
  triangles: 0,
  nearTriangles: 0,
  middleTriangles: 0,
  farTriangles: 0,
  loaded: 0,
  bytes: 0,
  skipped: 0,
  reads: 0,
  stacked: 0,
  editedColumns: 0,
  sides: 0,
  undersides: 0,
  highest: 0,
  lowest: 0,
  pixels: 0,
  center: '',
  gpuEstimate: 0,
};
const MiB = 1024 * 1024;
function frame(viewer: Viewer): LayerCamera {
  const { pixelsPerBlock } = viewer.worldFrame();
  const { eye, target, fov } = viewer.cameraFrame();
  return { eye, target, perspective: fov > 0, pixels: pixelsPerBlock };
}

// Shared by the regular editor and the read-only viewer. Never owns the
// camera or the exact 3x3 window, and never promotes a proxy to an edit hit.
export function useWorldHorizon(
  viewer: Viewer | null | undefined,
  view: BrowserView | undefined,
  atlas: SurfaceAtlas | undefined,
  enabled = true,
  controls?: {
    autoLod?: boolean;
    setAutoLod?: (next: boolean) => void;
    canvas?: HTMLCanvasElement | null;
    showMap?: { current?: () => void };
    blocked?: boolean;
  },
) {
  const layers = atlas?.layers;
  const meshes = useMemo(() => new WorldMeshes(), [layers]);
  const [local, setOptions] = useState<Options>({ automatic: true, radius: 12, budget: 64 });
  const { autoLod, setAutoLod } = controls ?? {};
  const options = useMemo(
    () => ({ ...local, automatic: autoLod ?? local.automatic }),
    [local, autoLod],
  );
  const [stats, setStats] = useState(initial);
  const configure = useCallback(
    (patch: Partial<Options>) => {
      if (patch.automatic !== undefined) setAutoLod?.(patch.automatic);
      setOptions((v) => ({ ...v, ...patch }));
    },
    [setAutoLod],
  );
  const trigger = useRef<() => void>(() => {});
  const refresh = useCallback(() => trigger.current(), []);
  const active = !!viewer && !!view && !!layers && enabled && view.meshY === undefined;
  const { canvas, showMap, blocked } = controls ?? {};
  const totalFaces = Math.min(80000, Math.floor((options.budget * MiB * 0.38) / (2 * 248)));
  const reserved = options.automatic ? Math.floor(totalFaces * 0.28) : 0;
  const skyline = useCityExtent(
    viewer,
    view,
    atlas,
    active && options.automatic,
    options.radius,
    reserved,
  );
  useLayoutEffect(() => {
    if (!active || !viewer || !canvas || !showMap || blocked) return;
    function zoom(e: WheelEvent) {
      if (
        !e.deltaY ||
        e.deltaY < 0 ||
        e.buttons ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey ||
        e.metaKey ||
        !showMap?.current
      )
        return;
      // The overhead map can display up to 16 CSS pixels per block. Its
      // transition cannot depend on the much wider oblique skyline limit.
      const { atZoomLimit, pixelsPerBlock } = viewer!.worldFrame();
      if (viewer!.cameraFrame().view !== 'top' || (!atZoomLimit && pixelsPerBlock > 16.01)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      showMap.current();
    }
    canvas.addEventListener('wheel', zoom, { capture: true, passive: false });
    return () => canvas.removeEventListener('wheel', zoom, true);
  }, [active, viewer, canvas, showMap, blocked]);
  useLayoutEffect(() => {
    if (active)
      return () => {
        layers!.sceneView(undefined);
        viewer!.setHorizon([]);
      };
  }, [active, viewer, layers]);
  useLayoutEffect(() => {
    if (!viewer || !active || !view || !layers) {
      setStats(initial);
      return;
    }
    viewer.setLod(options.automatic);
    const budget = options.budget * MiB;
    meshes.limit = Math.floor(budget * 0.12);
    meshes.trim();
    // Keep the existing workload ceiling, including transient vertex buffers.
    const maxFaces = totalFaces - reserved;
    const cx = Math.floor(view.center[0] / 16),
      cz = Math.floor(view.center[1] / 16);
    let committed = '-',
      lastPose = '',
      working = false,
      queued = false,
      raf = 0,
      stopped = false;
    const priority = (x: number, z: number, dx: number, dz: number) =>
      Math.hypot(x - cx, z - cz) - 0.38 * ((x - cx) * dx + (z - cz) * dz);
    function schedule(force = false) {
      if (stopped) return;
      if (working) {
        queued = true;
        return;
      }
      const camera = frame(viewer!);
      const deltaX = camera.target[0] - camera.eye[0],
        deltaZ = camera.target[2] - camera.eye[2];
      const d = Math.hypot(deltaX, deltaZ);
      const dx = deltaX / Math.max(0.01, d),
        dz = deltaZ / Math.max(0.01, d);
      const pose =
        [...camera.eye, ...camera.target, camera.pixels].map((n) => Math.round(n * 8)).join(',') +
        camera.perspective;
      if (!force && pose === lastPose) return;
      lastPose = pose;
      layers!.sceneView({
        center: view!.center,
        radius: options.radius,
        budget: options.budget * 0.5,
        direction: [dx, dz],
      });
      const available = Array.from(layers!.visible());
      const tasks = available.filter(
        (t) => t.profile && (Math.abs(t.x - cx) > 1 || Math.abs(t.z - cz) > 1),
      );
      tasks.sort((a, b) => priority(a.x, a.z, dx, dz) - priority(b.x, b.z, dx, dz));
      let at = 0,
        faces = 0,
        middleFaces = 0,
        skipped = 0,
        middle = 0;
      const batch: HorizonEntry[] = [];
      working = true;
      function step() {
        if (stopped) return;
        const until = performance.now() + 5;
        while (at < tasks.length) {
          if (faces >= maxFaces - 16) {
            skipped += tasks.length - at;
            break;
          }
          const tile = tasks[at++]!;
          if (tile !== layers!.tile(tile.x, tile.z)) continue;
          const entry = meshes.resolve(tile, layers!.tile, camera, options.automatic);
          if (!entry || faces + entry.faces.length / 7 > maxFaces) skipped++;
          else if (entry.faces.length) {
            batch.push(entry);
            faces += entry.faces.length / 7;
            if (entry.level === 'neighbourhood') {
              middle++;
              middleFaces += entry.faces.length / 7;
            }
          }
          if (performance.now() >= until && at < tasks.length) {
            raf = requestAnimationFrame(step);
            return;
          }
        }
        working = false;
        // A changed source must not be published from a partially built batch.
        const stale = tasks.some((t) => layers!.tile(t.x, t.z) !== t);
        if (!stale) {
          const signature = batch
            .map((t) => t.serial)
            .sort((a, b) => a - b)
            .join(',');
          if (committed !== signature) {
            viewer!.setHorizon(batch, (x, z) =>
              stopped
                ? []
                : meshes.bridge(
                    x,
                    z,
                    cx,
                    cz,
                    options.radius,
                    batch,
                    layers!.tile,
                    camera,
                    options.automatic,
                    maxFaces,
                  ),
            );
            committed = signature;
          }
          const s = layers!.stats,
            near = viewer!.lodStats();
          const next = {
            near: near.total,
            middle,
            far: batch.length - middle,
            triangles: faces * 2 + near.visibleTriangles,
            nearTriangles: near.visibleTriangles,
            middleTriangles: middleFaces * 2,
            farTriangles: (faces - middleFaces) * 2,
            loaded: available.filter((t) => t.profile).length,
            bytes: s.bytes + meshes.bytes + faces * 2 * horizonBytesPerFace,
            pending: s.pending,
            missing: available.filter((t) => t.overflow).length,
            skipped,
            reads: s.reads,
            center: view!.center.join(','),
            pixels: Math.round(camera.pixels * 100) / 100,
            stacked: batch.reduce((n, t) => n + t.stacked, 0),
            editedColumns: batch.reduce((n, t) => n + t.editedColumns, 0),
            sides: batch.reduce((n, t) => n + t.sides, 0),
            undersides: batch.reduce((n, t) => n + t.undersides, 0),
            highest: batch.length ? Math.max(...batch.map((t) => t.highest)) : 0,
            lowest: batch.length ? Math.min(...batch.map((t) => t.lowest)) : 0,
            gpuEstimate: faces * horizonBytesPerFace,
          };
          setStats((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
        }
        if (queued || stale) {
          queued = false;
          raf = requestAnimationFrame(() => schedule(true));
        }
      }
      // Neighbor transitions already have a clipped handoff. Coalesce the
      // editor's post-install refresh with this frame instead of submitting
      // the same geometry from two consecutive React effects.
      raf = requestAnimationFrame(step);
    }
    trigger.current = () => {
      committed = '-';
      schedule(true);
    };
    const detach = layers.subscribe(() => schedule(true));
    schedule(true);
    const timer = setInterval(() => schedule(), 150);
    return () => {
      stopped = true;
      clearInterval(timer);
      cancelAnimationFrame(raf);
      detach();
      trigger.current = () => {};
    };
  }, [active, viewer, view, layers, meshes, options]);
  const wide = skyline.info;
  const combined = {
    ...stats,
    gpuEstimate: stats.gpuEstimate + wide.faces * horizonBytesPerFace,
    bytes: stats.bytes + wide.faces * 2 * horizonBytesPerFace,
    triangles: stats.triangles + 2 * wide.faces,
    farTriangles: stats.farTriangles + 2 * wide.faces,
  };
  return { options, stats: combined, configure, refresh, active, skyline };
}

export function HorizonControls({
  horizon,
  inline = false,
}: {
  horizon: ReturnType<typeof useWorldHorizon>;
  inline?: boolean;
}) {
  const {
    active,
    options: { automatic, radius, budget },
    configure,
    stats: s,
  } = horizon;
  if (!active) return null;
  return (
    <div className="wb-row wb-lod" aria-label="完整世界远景">
      <button
        type="button"
        aria-pressed={automatic}
        onClick={() => configure({ automatic: !automatic })}
      >
        自动 LOD
      </button>
      {!inline && (
        <button
          type="button"
          disabled={!automatic && !horizon.skyline.wide}
          onClick={horizon.skyline.focus}
          title={
            automatic
              ? '保留当前落点，按已发现的存档范围拉远，已读取的天际线会逐步补全'
              : '开启自动 LOD 后可用'
          }
        >
          {horizon.skyline.wide ? '回到街区' : '全城远景'}
        </button>
      )}
      <select
        aria-label="远景视距"
        value={radius}
        onChange={(e) => configure({ radius: Number(e.target.value) })}
      >
        {[4, 8, 12, 16, 24, 32].map((n) => (
          <option key={n} value={n}>
            视距 {n} 区块
          </option>
        ))}
      </select>
      <select
        aria-label="远景缓存预算"
        value={budget}
        onChange={(e) => configure({ budget: Number(e.target.value) })}
      >
        {[16, 32, 64, 128, 256].map((n) => (
          <option key={n} value={n}>
            缓存 {n} MiB
          </option>
        ))}
      </select>
      <span
        aria-label="世界分层统计"
        data-near={s.near}
        data-skyline-faces={horizon.skyline.info.faces}
        data-skyline-sides={horizon.skyline.info.sides}
        data-skyline-height={horizon.skyline.info.highest}
        data-skyline-reach={horizon.skyline.info.reach}
        data-center={s.center}
        data-stacked-columns={s.stacked}
        data-edited-columns={s.editedColumns}
        data-side-faces={s.sides}
        data-under-faces={s.undersides}
        data-highest-y={s.highest}
        data-lowest-y={s.lowest}
        data-pixels-per-block={s.pixels}
        data-gpu-estimate={s.gpuEstimate}
        data-cache-limit={budget * MiB}
        data-reads={s.reads}
        data-middle={s.middle}
        data-far={s.far}
        data-triangles={s.triangles}
        data-loaded={s.loaded}
        data-pending={s.pending}
        data-cache-bytes={s.bytes}
        title={
          '近景 ' +
          s.nearTriangles +
          '、中景 ' +
          s.middleTriangles +
          '、远景 ' +
          s.farTriangles +
          ' 个三角形。' +
          '已知分层 ' +
          s.loaded +
          ' / ' +
          (radius * 2 + 1) ** 2 +
          ' 区块，未读取和未生成的区域留空。累计读取 ' +
          s.reads +
          ' 窗。估算缓存不含精细页、底图和驱动开销。'
        }
      >
        近 {s.near} 页 · 中 {s.middle} · 远 {s.far} · {s.triangles.toLocaleString()} 三角形 ·{' '}
        {(s.bytes / MiB).toFixed(1)} MiB
        {!!horizon.skyline.info.faces && ' · 城市轮廓 ' + horizon.skyline.info.stride + ' 格/采样'}
        {horizon.skyline.info.exhausted && ' · 超出远景预算的区域留空'}
        {s.pending > 0 && ' · 待载 ' + s.pending + ' 窗'}
      </span>
      {s.missing + s.skipped > 0 && (
        <span className="wb-warning" title="读取异常或超过简模预算的区块留空，请移近后精查">
          留空 {s.missing + s.skipped}
        </span>
      )}
    </div>
  );
}
