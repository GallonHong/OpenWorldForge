import { afterEach, expect, it, vi } from 'vitest';
import {
  CaptureMaterials,
  captureSnapshot,
  renderCapture,
  renderMaterialCapture,
  resolvePixel,
  type CaptureView,
} from '../../../viewport/src/index';
import type { PackSource } from '../resources/types';
import { dispatcher } from '../../../../apps/desktop/src/extraction/smart-mcp';
import type { SmartJob } from '../../../../apps/desktop/src/extraction/SmartJob';

vi.mock('../../../viewport/src/textures', async (imported) => ({
  ...(await imported<typeof import('../../../viewport/src/textures')>()),
  decodeTile: async (bytes: Uint8Array) => ({ pixels: bytes, frames: 1, thumbnail: 'test-only' }),
}));
const path = 'assets/minecraft/textures/block/stone.png';
const blocks = [{ x: -23, y: 13, z: -20, index: 0, state: 'minecraft:stone' }];
function tile() {
  const pixels = new Uint8Array(64 * 64 * 4);
  for (let k = 0; k < 64 * 64; k++) {
    const x = k % 64;
    pixels[k * 4 + (x < 32 ? 0 : 2)] = 255;
    pixels[4 * k + 3] = x === 32 ? 0 : 255;
  }
  return pixels;
}
function pack(read: PackSource['read'] = vi.fn(async () => tile())): PackSource {
  return {
    key: 'secret-pack-key',
    name: 'private-pack-name',
    edition: 'java',
    paths: new Set([path]),
    read,
  };
}
function scene() {
  let revision = 6;
  let batchId = 'trial';
  const job = {
    src: { min: [-23, 13, -20], size: [1, 1, 1] },
    getSnapshot: () => ({ revision, candidates: [], saved: [], batchId }),
    advice: async () => ({ anchors: [] }),
    blocks,
  } as unknown as SmartJob;
  return {
    job,
    advance: () => revision++,
    restart: () => {
      batchId = 'next';
    },
  };
}
afterEach(() => vi.unstubAllGlobals());
it('uses the first non-air material and keeps all six faces, negative coordinates and cutout hits stable', async () => {
  const source = captureSnapshot(blocks);
  const local = pack();
  const materials = new CaptureMaterials([local]);
  const options = { size: 64, padding: 0 };
  for (const view of ['top', 'bottom', 'left', 'right', 'back', 'front'] as CaptureView[]) {
    const flat = renderCapture(source, view, options);
    const { frame, material } = await renderMaterialCapture(
      source,
      view,
      options,
      materials,
      new AbortController().signal,
    );
    expect(material).toMatchObject({ mode: 'local', percent: 98 });
    expect(frame.ids).toEqual(flat.ids);
    expect(frame.depth).toEqual(flat.depth);
    expect(frame.rgba).not.toEqual(flat.rgba);
    if (view === 'top') {
      const pixel = (x: number) =>
        Array.from(frame.rgba.slice((64 * 30 + x) * 4, (64 * 30 + x) * 4 + 4));
      expect(pixel(12)).toEqual([255, 0, 0, 255]);
      expect(pixel(47)).toEqual([0, 0, 255, 255]);
      expect(pixel(32)).toEqual(
        Array.from(flat.rgba.slice((64 * 30 + 32) * 4, (64 * 30 + 32) * 4 + 4)),
      );
      expect(resolvePixel(source, frame, frame.camera.frameId, 32, 30)?.at).toEqual([-23, 13, -20]);
    }
  }
  expect(local.read).toHaveBeenCalledTimes(1);
});
function canvas(oversize = false) {
  const draws: Uint8ClampedArray[] = [];
  vi.stubGlobal('document', {
    createElement: () => ({
      getContext: () => ({
        createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: (image: { data: Uint8ClampedArray }) => draws.push(image.data),
      }),
      toBlob: (write: (b: Blob) => void) => write(new Blob(['composite'])),
      toDataURL: () =>
        'data:image/png;base64,' +
        (oversize && draws.length === 1 ? 'A'.repeat(1_100_000) : btoa('composite')),
    }),
  });
  return draws;
}
it('binds the pack to a grant, returns only composite images and preserves frame queries after changing views', async () => {
  const draws = canvas();
  const { job } = scene(),
    signal = new AbortController().signal;
  const layers = [pack()];
  const call = dispatcher(job, layers);
  layers.length = 0;
  const shot = await call('capture_slice', { view: 'top' }, signal);
  expect(shot).toMatchObject({
    material: { mode: 'local', percent: 98 },
    pngBase64: btoa('composite'),
  });
  const queried = await call(
    'resolve_pixel',
    { frameId: String(shot.frameId), x: 160, y: 160 },
    signal,
  );
  expect(queried).toMatchObject({ hit: { at: [-23, 13, -20], face: 3 } });
  const seen = await call('observe', { view: 'front' }, signal);
  expect(seen).toMatchObject({
    material: { mode: 'local' },
    labels: [],
    pngBase64: btoa('composite'),
  });
  expect(draws).toHaveLength(2);
  await expect(
    call('resolve_pixel', { frameId: String(shot.frameId), x: 160, y: 160 }, signal),
  ).rejects.toThrow(/过期/);
  expect(JSON.stringify([shot, seen])).not.toMatch(
    /secret-pack|private-pack|assets\/|stone.png|thumbnail|pixels|rgba|test-only/,
  );
});
it('retries over-budget annotated images in schematic colours and expires the previous batch even at the same revision', async () => {
  const draws = canvas(true);
  const { job, restart } = scene();
  const call = dispatcher(job, [pack()]),
    signal = new AbortController().signal;
  const seen = await call('observe', { view: 'top' }, signal);
  expect(draws).toHaveLength(2);
  expect(seen).toMatchObject({
    material: { mode: 'schematic', reason: '材质图超出传输预算' },
    size: 512,
    pngBase64: btoa('composite'),
  });
  const pixel = { frameId: String(seen.frameId), x: 256, y: 256 };
  expect(await call('resolve_pixel', pixel, signal)).toMatchObject({ hit: { at: [-23, 13, -20] } });
  restart();
  await expect(call('resolve_pixel', pixel, signal)).rejects.toThrow(/请重新取景/);
});
it('handles missing and broken local files without leaking the read error or changing the fallback', async () => {
  const draws = canvas();
  const { job } = scene(),
    signal = new AbortController().signal;
  for (const packs of [
    [],
    [
      pack(async () => {
        throw Error('private-folder/stone.png');
      }),
    ],
  ]) {
    const result = await dispatcher(job, packs)('capture_slice', { view: 'front' }, signal);
    expect(result).toMatchObject({ material: { mode: 'schematic', percent: 0 } });
    expect(JSON.stringify(result)).not.toMatch(/private|\.png/);
  }
  expect(draws.length).toBe(2);
  expect(draws[0]!.every((v, i) => v === draws[1]![i])).toBe(true);
});
it('does not publish a frame when revision changes or a grant expires during local texture preparation', async () => {
  const draws = canvas();
  const { job, advance } = scene(),
    abort = new AbortController();
  for (const stop of [advance, () => abort.abort()]) {
    const call = dispatcher(job, [
      pack(async () => {
        stop();
        return tile();
      }),
    ]);
    await expect(call('observe', { view: 'top' }, abort.signal)).rejects.toThrow(/旧帧失效|abort/i);
  }
  expect(draws).toHaveLength(0);
});
