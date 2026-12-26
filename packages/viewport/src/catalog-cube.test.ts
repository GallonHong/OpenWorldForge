import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PackSource } from '@owf/client';
import {
  catalogThumbnail,
  cubeSides,
  cubeThumbnailFaces,
  thumbnailFaces,
} from './catalog-thumbnail';

function pack(key: string, files: Record<string, string | number>): PackSource {
  return {
    key,
    name: key,
    edition: 'java',
    paths: new Set(Object.keys(files)),
    read: vi.fn(async (path: string) => {
      const content = files[path];
      if (typeof content === 'string') return new TextEncoder().encode(content);
      if (content === undefined) return;
      const png = new Uint8Array(25);
      const view = new DataView(png.buffer);
      view.setUint32(0, 0x89504e47);
      view.setUint32(16, 16);
      view.setUint32(20, 16);
      png[24] = content;
      return png;
    }),
  };
}

beforeEach(() => {
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => ({
    color: new Uint8Array(await blob.arrayBuffer())[24],
    close: vi.fn(),
  }));
  vi.stubGlobal('document', {
    createElement: () => {
      let color = 0;
      return {
        getContext: () => ({
          clearRect: vi.fn(),
          drawImage: (img: { color: number }) => {
            color = img.color;
          },
          getImageData: () => ({ data: new Uint8Array([color, 100, 100, 255]) }),
        }),
        toDataURL: () => `synthetic-${color}`,
      };
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

it('never substitutes another side for a requested face, including west = 0', async () => {
  const stack = [pack('single', { 'assets/minecraft/textures/block/furnace_top.png': 70 })];
  const state = { id: 'minecraft:furnace', properties: {} };
  expect(await catalogThumbnail(stack, state, 0)).toBeUndefined();
  expect(await catalogThumbnail(stack, state, 1)).toBeUndefined();
  expect(await catalogThumbnail(stack, state, 5)).toBeUndefined();
  expect(await catalogThumbnail(stack, state, 3)).toMatchObject({ src: 'synthetic-70' });
  expect(await catalogThumbnail(stack, state)).toMatchObject({ src: 'synthetic-70' });
  expect(stack[0]!.read).toHaveBeenCalledTimes(1);
});

it('loads three independent faces, retaining model rotations and overridden image priority', async () => {
  const model = pack('model', {
    'assets/probe/blockstates/box.json': JSON.stringify({
      variants: { '': { model: 'probe:block/box' } },
    }),
    'assets/probe/models/block/box.json': JSON.stringify({
      elements: [
        {
          from: [0, 0, 0],
          to: [16, 16, 16],
          faces: {
            up: { texture: 'probe:block/lid', rotation: 90 },
            south: { texture: 'probe:block/label', rotation: 180 },
            east: { texture: 'probe:block/line', rotation: 270 },
          },
        },
      ],
    }),
    'assets/probe/textures/block/lid.png': 1,
    'assets/probe/textures/block/label.png': 2,
    'assets/probe/textures/block/line.png': 3,
  });
  const high = pack('override', { 'assets/probe/textures/block/label.png': 4 });
  const stack = [high, model],
    state = { id: 'probe:box', properties: {} };
  const result = await Promise.all(cubeSides.map((side) => catalogThumbnail(stack, state, side)));
  expect(result.map((t) => [t?.src, t?.turns])).toEqual([
    ['synthetic-1', 1],
    ['synthetic-4', 2],
    ['synthetic-3', 3],
  ]);
  expect(result[1]?.source).toMatch(/^override\//);
  expect(high.read).toHaveBeenCalledTimes(1);
});

it('tints neutral grass only and shares a decoded side between east and south', async () => {
  const grass = { id: 'minecraft:grass_block', properties: {} };
  const base = pack('base', {
    'assets/minecraft/textures/block/grass_block_top.png': 100,
    'assets/minecraft/textures/block/grass_block_side.png': 62,
  });
  const high = pack('painted', { 'assets/minecraft/textures/block/grass_block_top.png': 36 });
  const stack = [base];
  const [top, south, east] = await Promise.all(
    cubeSides.map((side) => catalogThumbnail(stack, grass, side)),
  );
  expect(top?.tint).toBe('grass');
  expect(south?.tint).toBeUndefined();
  expect(south).toEqual(east);
  expect(base.read).toHaveBeenCalledTimes(2);
  expect((await catalogThumbnail([high, base], grass, 3))?.tint).toBeUndefined();
});

it('meets at the same top-front corner with darkened sides and clips partial geometry', () => {
  const state = { id: 'minecraft:stone', properties: {} };
  const faces = cubeThumbnailFaces(state);
  expect(faces.map((f) => f.side)).toEqual([3, 5, 1]);
  expect(faces.map((f) => f.shade)).toEqual([0, 0.14, 0.32]);
  for (const face of faces) {
    const [a, b, c, d, x, y] = face.transform.slice(7, -1).split(' ').map(Number);
    const u = face.side === 1 ? 0 : 64,
      v = face.side === 3 ? 64 : 0;
    expect([a! * u + c! * v + x!, b! * u + d! * v + y!]).toEqual([32, 30]);
  }
  const stair = { id: 'minecraft:oak_stairs', properties: { facing: 'west', half: 'top' } };
  expect(cubeThumbnailFaces(stair).map((f) => f.points)).toEqual(
    thumbnailFaces(stair).map((f) => f.points),
  );
  expect(
    cubeThumbnailFaces({ id: 'minecraft:brick_slab', properties: { type: 'double' } }),
  ).toEqual(faces);
});
