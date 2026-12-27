import { useLayoutEffect, useState } from 'react';
import type { createViewport, CameraFrame } from '@owf/viewport';
import type { BrowserView } from '../../../../packages/client/src/world-browser/desktop';
import type { SurfaceAtlas } from '../../../../packages/client/src/world-browser/surface-atlas';
import { extentRadius, skyline } from '../../../../packages/viewport/src/city-skyline';

const empty = {
  faces: 0,
  coverage: 0,
  stride: 0,
  exhausted: false,
  highest: 0,
  sides: 0,
  reach: 0,
};
type Viewer = ReturnType<typeof createViewport>;
export function useCityExtent(
  viewer: Viewer | null | undefined,
  view: BrowserView | undefined,
  atlas: SurfaceAtlas | undefined,
  active: boolean,
  radius: number,
  maxFaces: number,
) {
  const [info, setInfo] = useState(empty);
  const [home, remember] = useState<CameraFrame>();
  useLayoutEffect(() => {
    remember(undefined);
  }, [atlas]);
  const key = view?.center.join();
  useLayoutEffect(() => {
    if (!viewer || !active || !view || !atlas) {
      setInfo(empty);
      return;
    }
    let complete = '',
      activeJob = '',
      frameId = 0,
      ended = false,
      previousLimit = -1;
    const v = viewer,
      source = atlas,
      point = view.center;
    const center = [
      Math.floor(point[0] / 16) * 16 + 8,
      Math.floor(point[1] / 16) * 16 + 8,
    ] as const;
    let pending: ReturnType<typeof skyline> | undefined;
    function finish() {
      if (!pending || ended) return;
      const until = performance.now() + 3;
      do {
        const next = pending.next();
        if (next.done) {
          pending = undefined;
          const result = next.value;
          complete = activeJob;
          const faces = result.tile.faces!.length / 7;
          v.setSkyline(faces ? result.tile : undefined);
          setInfo({
            faces,
            coverage: result.crossed,
            stride: result.stride,
            highest: result.highest,
            exhausted: result.exhausted,
            sides: result.sideFaces,
            reach: previousLimit,
          });
          return;
        }
      } while (performance.now() < until);
      frameId = requestAnimationFrame(finish);
    }
    function pump() {
      if (ended) return;
      const frame = v.worldFrame();
      const limit = extentRadius(source, center);
      if (previousLimit !== limit) {
        v.setCityExtent(limit);
        previousLimit = limit;
      }
      const span = frame.span;
      if (span < (complete ? 14 : 18) * radius || !source.count || limit <= radius * 16) {
        cancelAnimationFrame(frameId);
        pending = undefined;
        if (complete) {
          complete = '';
          v.setSkyline();
          setInfo(empty);
        }
        return;
      }
      const reach = Math.min(limit, 2 ** Math.ceil(Math.log2(Math.max(1, span))));
      // Identification of a new native window invalidates all display-only
      // data, even if the camera stayed on the same block after an undo.
      const state = [reach, frame.generation, radius, maxFaces].join('/');
      if (pending && activeJob.startsWith(state + '/')) return;
      const id = state + '/' + source.count;
      if (complete === id) return;
      cancelAnimationFrame(frameId);
      activeJob = id;
      pending = skyline(source, { center, radius, reach, budget: maxFaces });
      frameId = requestAnimationFrame(finish);
    }
    pump();
    const trigger = setInterval(pump, 550);
    return () => {
      ended = true;
      clearInterval(trigger);
      cancelAnimationFrame(frameId);
      v.setSkyline();
    };
  }, [active, viewer, key, atlas, radius, maxFaces]);
  function focus() {
    if (!viewer || !atlas || !view) return;
    if (home) {
      viewer.returnToFrame(home);
      remember(undefined);
    } else {
      remember(viewer.cameraFrame());
      viewer.setCityExtent(extentRadius(atlas, view.center), true);
    }
  }
  return { info, focus, wide: !!home };
}
