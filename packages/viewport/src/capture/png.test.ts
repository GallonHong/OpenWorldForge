import { expect, it, vi } from 'vitest';
import { captureBuilding } from './png';

it('ties all elevations to one snapshot, preserves statistics and gives repeated runs distinct names', async () => {
  // Exercise browser-independent packaging. Actual Canvas PNG readback is
  // checked separately in Chromium, not simulated by this encoder stub.
  const context = {
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: () => {},
  };
  vi.stubGlobal('document', {
    createElement: () => ({
      getContext: () => context,
      toBlob: (callback: (data: Blob) => void) =>
        callback(new Blob(['fixture'], { type: 'image/png' })),
    }),
  });
  try {
    const blocks = [
      { x: -17, y: 3, z: 0, state: 'minecraft:oak_log[axis=y]' },
      { x: -16, y: 4, z: 0, state: 'minecraft:stone' },
    ];
    const job = captureBuilding(blocks, '楼 / A', { slice: { axis: 1, min: 3, max: 3 } });
    blocks[0]!.state = 'minecraft:bedrock';
    const { images, manifest } = await job;
    expect(manifest.blockCount).toBe(2);
    expect(manifest.includedBlocks).toBe(1);
    expect(manifest.bounds).toEqual({ min: [-17, 3, 0], max: [-16, 4, 0] });
    expect(manifest.materials).toContainEqual({ state: 'minecraft:oak_log[axis=y]', count: 1 });
    expect(images.map((i) => i.view)).toEqual(['front', 'right', 'back', 'left']);
    expect(images.map((i) => i.filename)).toEqual(manifest.views.map((v) => v.filename));
    for (const view of manifest.views) {
      expect(view.camera.revision).toBe(manifest.revision);
      expect(view.camera.size).toBe(1024);
      expect(view.visibleBlocks).toBe(1);
      expect(view.filename).toMatch(/^[a-z]+-[0-9a-f-]+\.png$/);
    }
    const again = await captureBuilding(blocks, '楼 / A');
    expect(again.manifest.runId).not.toBe(manifest.runId);
    expect(new Set([...images, ...again.images].map((i) => i.filename)).size).toBe(8);
  } finally {
    vi.unstubAllGlobals();
  }
});
