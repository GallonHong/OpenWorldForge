import { it, expect } from 'vitest';
import { archivePack, folderPack } from './pack';
import { textureArchive } from '../../../../tests/material-inputs';

it('opens nested Java and Bedrock resources in memory without exposing unrelated files', async () => {
  for (const [ext, path] of [
    ['jar', 'assets/minecraft/textures/block/dirt.png'],
    ['mcpack', 'textures/blocks/dirt.png'],
  ] as const) {
    const data = textureArchive('pack/' + path, 1);
    const source = await archivePack(new File([new Uint8Array(data)], 'demo.' + ext));
    expect(source.edition).toBe(ext === 'jar' ? 'java' : 'bedrock');
    expect(source.textureCount).toBe(1);
    expect((await source.read(path))?.slice(0, 4)).toEqual(new Uint8Array([137, 80, 78, 71]));
    expect(await source.read('../dirt.png')).toBeUndefined();
  }
});
it('rejects ambiguous folders, bad paths and unrelated archives', async () => {
  const file = (path: string) =>
    Object.defineProperty(new File(['x'], 'block.png'), 'webkitRelativePath', { value: path });
  const item = file('a/textures/blocks/dirt.png');
  expect(folderPack([item]).edition).toBe('bedrock');
  expect(() => folderPack([item, item])).toThrow();
  expect(() => folderPack([item, file('b/textures/blocks/dirt.png')])).toThrow();
  expect(() => folderPack([file('../textures/blocks/dirt.png')])).toThrow();
  await expect(archivePack(new File(['x'], 'wrong.zip'))).rejects.toThrow();
});
