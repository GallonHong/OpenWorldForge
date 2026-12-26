import { it, expect } from 'vitest';
import * as T from 'three';
import { stateParts } from '@owf/client';
import { captureSnapshot, renderCapture, resolvePixel, type CaptureView } from './frame';
import { captureBuilding } from './png';
import { shapeFaces } from '../shapes';
import { locateCell, pageGeometry } from '../voxels';

const block = (x: number, y: number, z: number, state = 'minecraft:stone') => ({ x, y, z, state });
const options = { size: 32, padding: 0 };

it('maps the P1-29C 2048² negative street fixture and distinguishes edges, unknown and stale pixels', () => {
  const blocks = [block(-16, 0, -32), block(111, 0, 95), block(-14, 8, -29)];
  const source = captureSnapshot(blocks);
  const frame = renderCapture(source, 'top', { size: 2048, padding: 0 });
  const pick = (x: number, y: number) => resolvePixel(source, frame, frame.camera.frameId, x, y);
  expect(pick(33, 50)).toMatchObject({
    at: [-14, 8, -29],
    page: [-1, 0, -2],
    local: [2, 8, 3],
    face: 3,
  });
  expect(pick(0, 0)).toMatchObject({ at: [-16, 0, -32], edge: true });
  expect(pick(2047, 2047)?.at).toEqual([111, 0, 95]);
  expect(pick(200, 200)).toBeNull();
  expect(() => pick(-1, 0)).toThrow(/超出/);
  expect(() => pick(2048, 0)).toThrow(/超出/);
  const newer = renderCapture(source, 'top', { ...options, zoom: 2 });
  expect(newer.camera.cropped).toBe(true);
  expect(() => resolvePixel(source, frame, newer.camera.frameId, 33, 50)).toThrow(/过期/);
  expect(() => resolvePixel(captureSnapshot(blocks), frame, frame.camera.frameId, 33, 50)).toThrow(
    /过期/,
  );
});

it('agrees with viewport merged-face picks on all six sides across negative pages', () => {
  const source = captureSnapshot(
    Array.from({ length: 256 }, (_, i) => block(-16 + (i % 16), -17, -32 + Math.floor(i / 16))),
  );
  for (const [face, view] of (
    ['left', 'right', 'bottom', 'top', 'back', 'front'] as CaptureView[]
  ).entries()) {
    const frame = renderCapture(source, view, options);
    const hit = resolvePixel(source, frame, frame.camera.frameId, 16, 16)!;
    expect(hit.face).toBe(face);
    const axis = face >> 1;
    const u = (axis + 1) % 3,
      v = (axis + 2) % 3;
    const local = [0, 15, 0] as [number, number, number];
    if (axis !== 1) local[axis] = face % 2 === 0 ? 0 : 15;
    const actual = locateCell(
      [-1, -2, -2],
      [...local, face, u === 1 ? 1 : 16, v === 1 ? 1 : 16, 1],
      new T.Vector3(...hit.point).add(new T.Vector3(16, 32, 32)),
    );
    expect(hit.at).toEqual(actual.at);
    expect(hit.page).toEqual(actual.page);
  }
});

it.each([
  'oak_slab[type=bottom]',
  'oak_stairs[half=top,facing=north,shape=outer_left]',
  'oak_fence[east=true]',
  'glass_pane[north=true]',
  'snow[layers=3]',
])('checks %s against actual viewport rays including thin gaps', (raw) => {
  const state = 'minecraft:' + raw;
  const source = captureSnapshot([block(-1, 0, 0, state)]);
  const { name: id, properties } = stateParts(state);
  const faces = shapeFaces([0, 0, 0, 0], { id, properties, count: 1 });
  const mesh = new T.Mesh(pageGeometry(faces, [new T.Color()]), new T.MeshBasicMaterial());
  for (const view of ['top', 'front', 'bottom', 'left', 'right', 'back'] as const) {
    const frame = renderCapture(source, view, options);
    const c = frame.camera;
    const direction = new T.Vector3().setComponent(c.d, -Math.sign(c.directions[2]));
    for (let x = 1; x < 32; x += 4)
      for (let y = 1; y < 32; y += 4) {
        const origin = new T.Vector3(0.5, 0.5, 0.5);
        origin.setComponent(c.u, 0.5 + Math.sign(c.directions[0]) * ((x + 0.5) / 32 - 0.5));
        origin.setComponent(c.v, 0.5 + Math.sign(c.directions[1]) * ((y + 0.5) / 32 - 0.5));
        origin.setComponent(c.d, c.face % 2 === 1 ? 2 : -1);
        const ray = new T.Raycaster(origin, direction).intersectObject(mesh)[0];
        const pixel = resolvePixel(source, frame, c.frameId, x, y);
        expect(pixel?.depth).toBe(ray?.distance);
        if (pixel) expect(pixel.at).toEqual([-1, 0, 0]);
      }
  }
  mesh.geometry.dispose();
  mesh.material.dispose();
});

it('picks nearest transparent layer and exposes the real wall only after a cut', () => {
  const source = captureSnapshot([
    block(0, 0, -1),
    block(0, 0, 0, 'minecraft:glass'),
    block(0, 0, -2, 'minecraft:gold_block'),
  ]);
  const front = renderCapture(source, 'front', options);
  const slice = renderCapture(source, 'front', {
    ...options,
    slice: { axis: 2, min: -2, max: -1 },
  });
  expect(front.camera.eye).toEqual(slice.camera.eye);
  expect(resolvePixel(source, front, front.camera.frameId, 16, 16)).toMatchObject({
    transparent: true,
    at: [0, 0, 0],
  });
  expect(resolvePixel(source, slice, slice.camera.frameId, 16, 16)).toMatchObject({
    transparent: false,
    at: [0, 0, -1],
  });
  expect(slice.included).toBe(2);
  expect(slice.ids.includes(3)).toBe(false);
  expect(front.rgba[4 * (16 * 32 + 16) + 3]).toBe(255);
});

it('rejects ambiguous snapshots and cancelled output', async () => {
  expect(() => captureSnapshot([block(0, 0, 0, 'minecraft:air')])).toThrow(/空气/);
  expect(() => captureSnapshot([block(0, 0, 0), block(0, 0, 0)])).toThrow(/重复/);
  expect(() => captureSnapshot([block(1.1, 0, 0)])).toThrow(/整数/);
  await expect(
    captureBuilding([block(0, 0, 0)], 'A', { signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ name: 'AbortError' });
});
