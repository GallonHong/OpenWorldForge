import { afterEach, expect, it, vi } from 'vitest';
import * as T from 'three';
import type { VoxelPreview, XYZ } from '@owf/client';
import { interpolateLine3 } from '../../client/src/free-build/gesture';
import { buildTarget, lockedCell } from './build-stroke';
import { createViewport, type Workplane } from './index';

const spec: Workplane = { min: [-16, 60, -16], max: [15, 75, 15], planeY: 64 };
const world: VoxelPreview = {
  version: 1,
  source: 'demo',
  min: spec.min,
  max: spec.max,
  palette: [],
  pages: [],
  chunks: 0,
  secondary: 0,
};
const stone: VoxelPreview = {
  ...world,
  palette: [{ id: 'minecraft:stone', count: 1, properties: {} }],
  pages: [{ at: [0, 3, 0], quads: [[0, 15, 0, 3, 1, 1, 0]] }],
};
let previewCount = 0;
vi.mock('three', async (original) => {
  const three = await original<typeof import('three')>();
  return {
    ...three,
    WebGLRenderer: class {
      shadowMap = {};
      setPixelRatio() {}
      setSize() {}
      dispose() {}
      render(scene: T.Scene, camera: T.Camera) {
        scene.updateMatrixWorld();
        camera.updateMatrixWorld();
        previewCount = 0;
        scene.traverseVisible((mesh) => {
          if (mesh instanceof three.InstancedMesh) previewCount += mesh.count;
        });
      }
    },
  };
});
let view: ReturnType<typeof createViewport>;
afterEach(() => {
  view?.dispose();
  vi.unstubAllGlobals();
});
function setup(input = world) {
  const doc = new EventTarget();
  vi.stubGlobal('window', Object.assign(new EventTarget(), { devicePixelRatio: 1 }));
  vi.stubGlobal('document', doc);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  // Dispatch capture ahead of OrbitControls even on Node's registration-ordered EventTarget.
  const capture = new EventTarget(),
    bubble = new EventTarget();
  const route = (o?: boolean | EventListenerOptions) =>
    (typeof o === 'boolean' ? o : o?.capture) ? capture : bubble;
  const canvas = {
    clientWidth: 800,
    clientHeight: 600,
    style: {},
    getRootNode: () => doc,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
    }),
    setPointerCapture: vi.fn(),
    hasPointerCapture: () => true,
    releasePointerCapture: vi.fn(),
    focus: vi.fn(),
    addEventListener(
      type: string,
      handler: EventListener,
      options?: boolean | AddEventListenerOptions,
    ) {
      route(options).addEventListener(type, handler, options);
    },
    removeEventListener(
      type: string,
      handler: EventListener,
      options?: boolean | EventListenerOptions,
    ) {
      route(options).removeEventListener(type, handler, options);
    },
  } as unknown as HTMLCanvasElement;
  const callbacks = {
    onBuildStart: vi.fn(),
    onBuildStroke: vi.fn(),
    onBuildHover: vi.fn(),
    onBuildSample: vi.fn(),
    onBuildError: vi.fn(),
    onFlight: vi.fn(),
    onSpeed: vi.fn(),
    onRotate: vi.fn(),
    onPick: vi.fn(),
    onBlock: vi.fn(),
    onSelection: vi.fn(),
  };
  view = createViewport(canvas, callbacks);
  view.loadWorld(input, false, spec);
  view.setView('top');
  view.setBuildMode(true);
  function pointer(
    type: string,
    x: number,
    y = 305,
    button = 0,
    shiftKey = false,
    buttons = type === 'pointerup' ? 0 : [1, 4, 2][button],
  ) {
    const e = Object.assign(new Event(type, { cancelable: true }), {
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      clientX: x,
      clientY: y,
      pageX: x,
      pageY: y,
      button,
      buttons,
      shiftKey,
    });
    let stopped = false;
    const stop = e.stopImmediatePropagation.bind(e);
    e.stopImmediatePropagation = () => {
      stopped = true;
      stop();
    };
    capture.dispatchEvent(e);
    if (!stopped) bubble.dispatchEvent(e);
  }
  return { ...callbacks, pointer };
}

it('locks every face to its adjacent layer and erases inside the surface', () => {
  const at: XYZ = [4, 8, 12];
  for (let face = 0; face < 6; face++) {
    const target = { at, hit: { face, state: 0, at, page: at, local: at } };
    const place = buildTarget(target, 'place')!;
    const erase = buildTarget(target, 'erase')!;
    expect(erase.at).toEqual(at);
    expect(place.axis).toBe(face >> 1);
    const sign = face % 2 ? 1 : -1;
    expect(place.at[place.axis]).toBe(at[place.axis] + sign);
    const ray = new T.Ray(
      new T.Vector3(6.2, 10.2, 14.2).setComponent(place.axis, at[place.axis] + sign * 5),
      new T.Vector3().setComponent(place.axis, -sign),
    );
    const drag = lockedCell(ray, new T.Vector3(), place)!;
    expect(drag[place.axis]).toBe(place.at[place.axis]);
    expect(drag[(place.axis + 1) % 3]).toBe(at[(place.axis + 1) % 3]! + 2);
    expect(
      lockedCell(new T.Ray(new T.Vector3(), new T.Vector3()), new T.Vector3(), place),
    ).toBeNull();
  }
  expect(buildTarget({ at }, 'erase')).toBeNull();
});
it('previews Rust line tie-breaks in either direction', () => {
  const points = interpolateLine3([0, 64, 0], [2, 64, -1]);
  expect(points).toEqual([
    [0, 64, 0],
    [1, 64, -1],
    [2, 64, -1],
  ]);
  expect(interpolateLine3([2, 64, -1], [0, 64, 0])).toEqual(points.reverse());
  expect(() => interpolateLine3([-2147483648, 0, 0], [2147483647, 0, 0])).toThrow();
});
it('previews five cells but submits only the two endpoint samples once', () => {
  const { pointer, onBuildStroke, onBuildStart, onSelection } = setup();
  pointer('pointermove', 383, 305, -1, false, 0);
  expect(previewCount).toBe(1);
  pointer('pointerdown', 383);
  pointer('pointermove', 428);
  pointer('pointermove', 428);
  expect(previewCount).toBe(5);
  expect(onBuildStroke).not.toHaveBeenCalled();
  pointer('pointerup', 428);
  expect(previewCount).toBe(0);
  expect(onBuildStart).toHaveBeenCalledOnce();
  expect(onBuildStroke).toHaveBeenCalledExactlyOnceWith({
    mode: 'place',
    axis: 1,
    samples: [
      [-2, 64, 0],
      [2, 64, 0],
    ],
  });
  expect(onSelection).not.toHaveBeenCalled();
});
it('places outside a hit, erases inside, and samples only a short middle click', () => {
  const { pointer, onBuildStroke, onBuildSample } = setup(stone);
  for (const shift of [false, true]) {
    pointer('pointerdown', 405, 305, 0, shift);
    pointer('pointerup', 405, 305, 0, shift);
  }
  expect(onBuildStroke).toHaveBeenNthCalledWith(1, {
    mode: 'place',
    axis: 1,
    samples: [[0, 64, 0]],
  });
  expect(onBuildStroke).toHaveBeenNthCalledWith(2, {
    mode: 'erase',
    axis: 1,
    samples: [[0, 63, 0]],
  });
  pointer('pointerdown', 405, 305, 1);
  pointer('pointerup', 405, 305, 1);
  expect(onBuildSample).toHaveBeenCalledExactlyOnceWith([0, 63, 0]);
  const before = view.capture();
  pointer('pointerdown', 405, 305, 1);
  pointer('pointermove', 450, 305, 1);
  pointer('pointerup', 450, 305, 1);
  expect(onBuildSample).toHaveBeenCalledOnce();
  expect(view.capture().target).not.toEqual(before.target);
});
it('discards cancelled, lost, unfocused and interrupted strokes, restoring ordinary selection', () => {
  const { pointer, onBuildStroke, onSelection } = setup();
  for (const stop of [
    () => pointer('pointercancel', 383),
    () => pointer('lostpointercapture', 383),
    () => window.dispatchEvent(new Event('blur')),
    () => view.cancelBuildStroke(),
    () => view.setBuildMode(false),
  ]) {
    pointer('pointerdown', 383);
    stop();
    pointer('pointerup', 428);
    expect(previewCount).toBe(0);
  }
  expect(onBuildStroke).not.toHaveBeenCalled();
  pointer('pointerdown', 383);
  pointer('pointerup', 383);
  expect(onSelection).toHaveBeenCalledOnce();
});
it('preserves right-button flight and never writes during flight', () => {
  const { pointer, onFlight, onBuildStroke } = setup();
  view.setView('perspective');
  pointer('pointerdown', 400, 300, 2);
  expect(onFlight).toHaveBeenCalledWith(true);
  pointer('pointerdown', 400, 300, 0, false, 3);
  pointer('pointerup', 400, 300, 2);
  expect(onFlight).toHaveBeenCalledWith(false);
  expect(onBuildStroke).not.toHaveBeenCalled();
});
it('rejects a drag across the project boundary, and disables building during a pending edit', () => {
  const { pointer, onBuildStroke, onBuildError } = setup();
  pointer('pointerdown', 383);
  pointer('pointermove', 700);
  pointer('pointerup', 385);
  expect(onBuildStroke).not.toHaveBeenCalled();
  expect(onBuildError).toHaveBeenCalledWith(expect.stringContaining('超出可写范围'));
  view.loadWorld(
    { ...world, edit: { pending: 2 } as NonNullable<VoxelPreview['edit']> },
    true,
    spec,
  );
  pointer('pointerdown', 383);
  pointer('pointerup', 383);
  expect(onBuildStroke).not.toHaveBeenCalled();
});
