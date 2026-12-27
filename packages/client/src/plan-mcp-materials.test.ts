import { it, expect, vi } from 'vitest';
import type { PackSource } from './resources/types';
import { PlanFrames, planCamera } from '../../../apps/desktop/src/world-planning/mcp/plan-frames';
import { sampleTile } from '../../../apps/desktop/src/world-planning/mcp/plan-materials';
import type { Runs } from '../../../apps/desktop/src/world-planning/mcp/plan-audit';
import type { PlanPreview } from './world-plan';
vi.mock('../../viewport/src/textures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../viewport/src/textures')>();
  return {
    ...actual,
    decodeTile: async (bytes: Uint8Array) => {
      if (!bytes.length) throw Error('corrupt');
      return { pixels: bytes, frames: 1, thumbnail: '' };
    },
  };
});
function tile() {
  const rgba = new Uint8Array(64 * 64 * 4);
  for (let j = 0; j < 64; j++)
    for (let i = 0; i < 64; i++) {
      const o = (j * 64 + i) * 4;
      rgba[o + (i < 32 ? 0 : 2)] = 255;
      rgba[o + 3] = Math.abs(i - 32) < 5 && Math.abs(j - 32) < 5 ? 0 : 255;
    }
  return { rgba, tint: undefined, turns: 0 };
}
it('samples face-specific repeated UVs, rotation, tint and alpha rather than an average', () => {
  const t = tile();
  expect(sampleTile(t, 3, -0.75, 64, 0.25)).toBe(0xff0000);
  expect(sampleTile(t, 3, -0.25, 64, 0.25)).toBe(0x0000ff);
  expect(sampleTile(t, 3, 0.5, 64, 0.5)).toBe(-1);
  expect(sampleTile(t, 0, 0.2, 0.4, 0.25)).toBe(0xff0000);
  expect(sampleTile(t, 1, 0.2, 0.4, 0.25)).toBe(0x0000ff);
  expect(sampleTile({ ...t, turns: 1 }, 3, 0.75, 64, 0.25)).toBe(0xff0000);
  const tint = sampleTile({ ...t, tint: 'grass' }, 3, 0.25, 64, 0.25);
  expect(tint).toBeGreaterThan(0);
  expect(tint).toBeLessThan(0xff0000);
});
it('keeps close detail, averages distant colour in linear space and retains exact alpha hits', () => {
  const t = tile();
  const roof = sampleTile(t, 3, 0.25, 64, 0.25, 1);
  expect((roof >> 16) & 255).toBeGreaterThanOrEqual(184);
  expect(roof & 255).toBeGreaterThanOrEqual(184);
  expect((roof >> 8) & 255).toBe(0);
  expect(sampleTile(t, 3, 0.5, 64, 0.5, 1)).toBe(-1);
  expect(sampleTile(t, 3, 0.25, 64, 0.25, 1 / 64)).toBe(0xff0000);
  expect(sampleTile(t, 3, 0.75, 64, 0.25, 1 / 64)).toBe(0x0000ff);
  expect(sampleTile(t, 3, -0.75, 64, 0.25, 100)).toBe(roof);
});
it('shares resolver priority across four views, makes transparent pixels pick-through and reports a missing pack', async () => {
  const path = 'assets/minecraft/textures/block/stone.png';
  const good: PackSource = {
    key: 'synthetic-png',
    name: 'internal test only',
    edition: 'java',
    paths: new Set([path]),
    read: vi.fn(async () => tile().rgba),
  };
  const broken = { ...good, key: 'broken', read: vi.fn(async () => new Uint8Array()) };
  const runs: Runs = {
    offset: [-64, 63, -64],
    height: 8,
    palette: ['minecraft:air', 'minecraft:stone', 'minecraft:dirt'],
    runs: [
      [64, 64, 0, 1, 2],
      [64, 64, 1, 4, 1],
    ],
  };
  const map: PlanPreview = {
    columns: Array.from({ length: 16384 }, () => [63, null, false, false, false]),
  };
  const frames = new PlanFrames(),
    binding = { batchId: 'test', revision: 0 };
  const signal = new AbortController().signal;
  frames.setPacks([broken, good]);
  await frames.prepare(runs, signal);
  for (const view of ['top', 'iso', 'walk', 'section']) {
    const camera = planCamera(
      {
        view,
        span: 8,
        sliceY: view === 'walk' ? 64 : 66,
        centerX: 0,
        centerZ: view === 'walk' ? 4 : 0,
      },
      map,
    );
    const r = frames.capture(binding, map, camera, 'manual', true, runs);
    expect(JSON.stringify(r)).not.toMatch(/synthetic-png|internal test|minecraft\/textures/);
    expect(r.frame.textures).toMatchObject({
      mode: 'local',
      matchedPixels: expect.any(Number),
      clippedSamples: expect.any(Number),
    });
    expect('matchedPixels' in r.frame.textures && r.frame.textures.matchedPixels).toBeGreaterThan(
      0,
    );
    expect('clippedSamples' in r.frame.textures && r.frame.textures.clippedSamples).toBeGreaterThan(
      0,
    );
    if (view === 'top' || view === 'section') {
      const hit = frames.locate(binding, { frameId: r.frameId, x: 216, y: 216 }).hit;
      if (view === 'top') expect(hit?.at).toEqual([0, 63, 0]);
      else expect(hit).toBeNull();
    }
  }
  expect(good.read).toHaveBeenCalledTimes(1);
  expect(broken.read).toHaveBeenCalledTimes(1);
  const iso = planCamera({ view: 'iso', sliceY: 65 }, map),
    last = frames.frameId;
  frames.setPacks([broken]);
  await frames.prepare(runs, signal);
  expect(frames.locate(binding, { frameId: last, x: 192, y: 192 }).error?.code).toBe('STALE_FRAME');
  const partial = frames.capture(binding, map, iso, 'manual', true, runs).frame;
  expect(partial.textures.percent).toBe(0);
  expect(partial.legend).toContain('回退示意色');
  frames.setPacks([]);
  expect(frames.capture(binding, map, iso, 'manual', true, runs).frame.legend).toContain(
    '载入原版',
  );
  expect(frames.capture(binding, map, iso, 'manual', true, runs).frame.textures.mode).toBe(
    'schematic',
  );
});
