import { expect, it, vi } from 'vitest';
import * as T from 'three';
import type { VoxelPreview } from '@owf/client';
import { buildVoxels } from './voxels';
import { createWorkplane, type Workplane } from './workplane';

const spec: Workplane = { min: [-16, 60, -16], max: [15, 75, 15], planeY: 64 };
function empty(plane: Workplane = spec): VoxelPreview {
  return {
    version: 1,
    source: 'demo',
    min: plane.min,
    max: plane.max,
    chunks: 0,
    secondary: 0,
    palette: [],
    pages: [],
  };
}
function down(x: number, z: number, y = 20) {
  return new T.Raycaster(new T.Vector3(x, y, z), new T.Vector3(0, -1, 0));
}

it('fits the empty workplane and renders a bounded grid, without touching serialized data', () => {
  const world = empty();
  const before = JSON.stringify(world);
  const v = buildVoxels(world, vi.fn(), undefined, spec);
  const grid = v.workplane!.grid;
  expect(v.box.getCenter(new T.Vector3()).toArray()).toEqual([0, 4.5, 0]);
  expect(v.box.getSize(new T.Vector3()).toArray()).toEqual([32, 1, 32]);
  expect(grid.geometry.getAttribute('position').count).toBe(2 * (33 + 33));
  expect(grid.position.toArray()).toEqual([-16, 4.006, -16]);
  expect(v.pick(down(1, 1))).toBeNull();
  expect(v.target(down(-0.01, -0.1))).toEqual({ at: [-1, 64, -1] });
  expect(v.target(down(-16, -16))).toEqual({ at: [-16, 64, -16] });
  expect(v.target(down(15.99, 15.99))).toEqual({ at: [15, 64, 15] });
  expect(v.target(down(16, 15))).toBeNull();
  expect(v.target(down(-16.01, 0))).toBeNull();
  expect(v.target(down(1, 1, 3))).toBeNull();
  expect(v.target(new T.Raycaster(new T.Vector3(0, 12, 0), new T.Vector3(1, 0, 0)))).toBeNull();
  expect(v.target(down(NaN, 0))).toBeNull();
  const dispose = vi.spyOn(grid.geometry, 'dispose');
  v.dispose();
  expect(dispose).toHaveBeenCalledOnce();
  expect(JSON.stringify(world)).toBe(before);
});

it('uses the actual Y=63 surface first and restores grid targets after deleting the final cell', () => {
  const world = empty();
  world.palette.push({ id: 'minecraft:stone', count: 1, properties: {} });
  world.pages.push({ at: [0, 3, 0], quads: [[0, 15, 0, 3, 1, 1, 0]] });
  const v = buildVoxels(world, vi.fn(), undefined, spec);
  v.group.updateMatrixWorld(true);
  expect(v.target(down(0.2, 0.3))).toMatchObject({
    at: [0, 63, 0],
    hit: { at: [0, 63, 0], face: 3, state: 0 },
  });
  expect(v.target(down(-0.2, 0.3))).toEqual({ at: [-1, 64, 0] });
  const cleared = buildVoxels(empty(), vi.fn(), v.anchor, spec);
  v.dispose();
  expect(cleared.target(down(0.2, 0.3))).toEqual({ at: [0, 64, 0] });
  cleared.dispose();
});

it('retains fractional precision at both signed extremes and avoids rendering distant axes', () => {
  const limit = 2147483647,
    low = -2147483648;
  const edge: Workplane = {
    min: [limit - 1, limit, low],
    max: [limit, limit, low + 1],
    planeY: limit,
  };
  const v = buildVoxels(empty(edge), vi.fn(), undefined, edge);
  expect(v.target(down(1 - 1e-8, -1 + 1e-8))).toEqual({ at: [limit, limit, low] });
  expect(v.target(down(-1e-8, -1e-8))).toEqual({ at: [limit - 1, limit, low] });
  expect(v.target(down(1, 0))).toBeNull();
  expect(v.target(down(0, -1 - 1e-8))).toBeNull();
  expect(v.workplane!.grid.geometry.getAttribute('position').count).toBe(12);
  v.dispose();
});

it('requires explicit, finite, in-budget bounds and keeps old projects on the legacy path', () => {
  const v = buildVoxels(empty(), vi.fn());
  expect(v.target(down(0, 0))).toBeNull();
  expect(v.workplane).toBeUndefined();
  v.dispose();
  const invalid: Workplane[] = [
    { ...spec, planeY: 76 },
    { ...spec, max: [2147483648, 75, 0] },
    { ...spec, min: [-2147483648, 60, 0] },
    { ...spec, min: [-16.1, 60, 0] },
    { ...spec, max: [-17, 75, 15] },
    { ...spec, max: [495, 571, 495] },
  ];
  for (const value of invalid) expect(createWorkplane(value, new T.Vector3())).toBeUndefined();
});

vi.mock('three', async (importOriginal) => {
  const three = await importOriginal<typeof import('three')>();
  return {
    ...three,
    WebGLRenderer: class {
      shadowMap = {};
      setSize() {}
      setPixelRatio() {}
      render(scene: T.Scene, camera: T.Camera) {
        scene.updateMatrixWorld();
        camera.updateMatrixWorld();
      }
      dispose() {}
    },
  };
});

it('picks a single cell, drags across blank cells and cancels an invalid endpoint using the camera', async () => {
  const { createViewport } = await import('./index');
  const doc = new EventTarget();
  vi.stubGlobal('window', Object.assign(new EventTarget(), { devicePixelRatio: 1 }));
  vi.stubGlobal('document', doc);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  // Node's EventTarget runs listeners in registration order even for capture listeners.
  // Simulate browser capture before OrbitControls gets the bubbling phase.
  const capture = new EventTarget(),
    bubble = new EventTarget();
  function route(options?: boolean | EventListenerOptions) {
    return (typeof options === 'boolean' ? options : options?.capture) ? capture : bubble;
  }
  const canvas = Object.assign(new EventTarget(), {
    getContext: () => ({
      isContextLost: () => false,
      getContextAttributes: () => ({ alpha: true }),
    }),
    addEventListener(
      type: string,
      listener: EventListener,
      opt?: boolean | AddEventListenerOptions,
    ) {
      route(opt).addEventListener(type, listener, opt);
    },
    removeEventListener(
      type: string,
      listener: EventListener,
      opt?: boolean | EventListenerOptions,
    ) {
      route(opt).removeEventListener(type, listener, opt);
    },
    dispatchEvent(e: Event) {
      return capture.dispatchEvent(e) && bubble.dispatchEvent(e);
    },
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
    focus: vi.fn(),
    setPointerCapture: vi.fn(),
    hasPointerCapture: () => true,
    releasePointerCapture: vi.fn(),
  }) as unknown as HTMLCanvasElement;
  const pointer = (type: string, x: number, y: number) =>
    canvas.dispatchEvent(
      Object.assign(new Event(type, { cancelable: true }), {
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        isPrimary: true,
        clientX: x,
        clientY: y,
        pageX: x,
        pageY: y,
      }),
    );
  const onSelection = vi.fn(),
    onWorkplane = vi.fn();
  const viewer = createViewport(canvas, {
    onSelection,
    onWorkplane,
    onRotate: vi.fn(),
    onBlock: vi.fn(),
    onSpeed: vi.fn(),
    onFlight: vi.fn(),
    onPick: vi.fn(),
  });
  try {
    viewer.loadWorld(empty(), false, spec);
    viewer.setView('top');
    const from = viewer.pickWorkplaneAt(364, 264)!;
    const to = viewer.pickWorkplaneAt(438, 338)!;
    expect(from[1]).toBe(64);
    expect(to[0]).toBeGreaterThan(from[0]);
    expect(to[2]).toBeGreaterThan(from[2]);
    pointer('pointerdown', 364, 264);
    pointer('pointerup', 364, 264);
    expect(onWorkplane).toHaveBeenCalledWith(from);
    expect(onSelection).toHaveBeenCalledWith({ min: from, max: from }, 'replace');
    viewer.setBoxMode(true);
    pointer('pointerdown', 364, 264);
    pointer('pointermove', 438, 338);
    pointer('pointerup', 438, 338);
    expect(onSelection).toHaveBeenLastCalledWith({ min: from, max: to }, 'replace', undefined);
    pointer('pointerdown', 364, 264);
    pointer('pointerup', 799, 599);
    expect(onSelection).toHaveBeenCalledTimes(2);
    viewer.loadWorld(empty());
    expect(viewer.pickWorkplaneAt(400, 300)).toBeNull();
  } finally {
    viewer.dispose();
    vi.unstubAllGlobals();
  }
});
