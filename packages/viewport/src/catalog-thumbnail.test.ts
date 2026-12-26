import { afterEach, expect, it, vi } from 'vitest';
import type { PackSource } from '@owf/client';
import { catalogThumbnail, thumbnailFaces } from './catalog-thumbnail';

const spruce = Object.freeze({
  id: 'minecraft:planks',
  properties: Object.freeze({ wood_type: 'spruce' }),
});
function pack(key: string, valid = true): PackSource {
  const bytes = new Uint8Array(24);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, valid ? 0x89504e47 : 0);
  view.setUint32(16, 16);
  view.setUint32(20, 16);
  return {
    key,
    name: key,
    edition: 'bedrock',
    paths: new Set(['textures/blocks/planks_spruce.png']),
    read: vi.fn(async () => bytes),
  };
}
afterEach(() => vi.unstubAllGlobals());

it('uses the native wood variant, shares decoded tiles and refreshes the stack without changing the material', async () => {
  // Exercise the actual resolver, file checks and tile cache with a synthetic browser bitmap.
  const close = vi.fn();
  vi.stubGlobal('createImageBitmap', async () => ({ close }));
  vi.stubGlobal('document', {
    createElement: () => ({
      getContext: () => ({
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        getImageData: () => ({ data: new Uint8Array(64 * 64 * 4) }),
      }),
      toDataURL: () => 'data:image/png;base64,fixture',
    }),
  });
  const corrupt = pack('corrupt', false),
    a = pack('base'),
    b = pack('override');
  const stack = [corrupt, a, b];
  const [first, second] = await Promise.all([
    catalogThumbnail(stack, spruce),
    catalogThumbnail(stack, spruce),
  ]);
  expect(first?.source).toBe('base/textures/blocks/planks_spruce.png');
  expect(second).toEqual(first);
  expect(a.read).toHaveBeenCalledTimes(1);
  expect(corrupt.read).toHaveBeenCalledTimes(1);
  expect(b.read).not.toHaveBeenCalled();
  expect((await catalogThumbnail([b, a], spruce))?.source).toBe(
    'override/textures/blocks/planks_spruce.png',
  );
  expect(close).toHaveBeenCalledTimes(2);
  expect(spruce).toEqual({ id: 'minecraft:planks', properties: { wood_type: 'spruce' } });
});
it('uses the fallback for empty packs, invalid images and other wood types', async () => {
  expect(await catalogThumbnail([], spruce)).toBeUndefined();
  expect(await catalogThumbnail([pack('bad', false)], spruce)).toBeUndefined();
  const other = pack('spruce-only');
  expect(
    await catalogThumbnail([other], { id: spruce.id, properties: { wood_type: 'oak' } }),
  ).toBeUndefined();
  expect(other.read).not.toHaveBeenCalled();
});
it('previews facing and vertical half with the viewport shape rules', () => {
  const stair = { id: 'minecraft:oak_stairs', properties: { facing: 'north', half: 'bottom' } };
  const faces = thumbnailFaces(stair);
  expect(faces.length).toBeGreaterThan(3);
  expect(faces).toEqual(
    thumbnailFaces({ id: stair.id, properties: { weirdo_direction: 3, upside_down_bit: false } }),
  );
  expect(faces).not.toEqual(thumbnailFaces({ ...stair, properties: { facing: 'south' } }));
  expect(faces).not.toEqual(
    thumbnailFaces({ ...stair, properties: { facing: 'north', half: 'top' } }),
  );
});
