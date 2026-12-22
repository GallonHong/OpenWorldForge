import { describe, expect, it, vi } from 'vitest';
import type { PackSource } from '../types';
import { MAX_JSON_BYTES, MAX_WARNINGS } from './constants';
import { PackIndex, WarningCollector, isSafeRelativePath, parseNamespacedId } from './index';

function makePack(
  key: string,
  edition: 'java' | 'bedrock',
  files: Record<string, string | Uint8Array>,
): PackSource & { readCounts: Map<string, number> } {
  const encoder = new TextEncoder();
  const readCounts = new Map<string, number>();
  const data = new Map<string, Uint8Array>();
  for (const [path, value] of Object.entries(files)) {
    data.set(path, typeof value === 'string' ? encoder.encode(value) : value);
  }
  return {
    key,
    name: key,
    edition,
    paths: new Set(data.keys()),
    readCounts,
    async read(path: string): Promise<Uint8Array | undefined> {
      readCounts.set(path, (readCounts.get(path) ?? 0) + 1);
      await Promise.resolve();
      return data.get(path);
    },
  };
}

describe('path safety and namespaced IDs', () => {
  it('accepts safe relative paths and rejects traversal, absolute, backslash, protocol, and control chars', () => {
    expect(isSafeRelativePath('assets/minecraft/textures/block/stone.png')).toBe(true);
    expect(isSafeRelativePath('textures/terrain_texture.json')).toBe(true);
    expect(isSafeRelativePath('Assets/CaseSensitive.PNG')).toBe(true);

    for (const bad of [
      '',
      '/assets/stone.png',
      'assets//stone.png',
      'assets/./stone.png',
      'assets/../secret.png',
      '../secret.png',
      'assets\\stone.png',
      'C:\\windows\\system32',
      'C:foo/bar.png',
      'http://example.com/a.png',
      'https://example.com/a.png',
      'file:///etc/passwd',
      'data:image/png;base64,abc',
      'assets/bad\0name.png',
      'assets/bad\nname.png',
    ]) {
      expect(isSafeRelativePath(bad), bad).toBe(false);
    }
  });

  it('parses valid namespaced IDs and rejects malformed ones', () => {
    expect(parseNamespacedId('minecraft:stone_bricks')).toEqual({
      namespace: 'minecraft',
      path: 'stone_bricks',
    });
    expect(parseNamespacedId('block/oak_log')).toEqual({
      namespace: 'minecraft',
      path: 'block/oak_log',
    });
    expect(parseNamespacedId('custom_ns:block/tile_01', 'other')).toEqual({
      namespace: 'custom_ns',
      path: 'block/tile_01',
    });

    for (const bad of [
      '',
      ':stone',
      'minecraft:',
      'a:b:c',
      'minecraft:../stone',
      'minecraft:bad name',
      'http://evil.example/a',
      'minecraft:a\\b',
    ]) {
      expect(parseNamespacedId(bad), bad).toBeUndefined();
    }
  });
});

describe('PackIndex layering, case sensitivity, and coalesced reads', () => {
  it('enforces case sensitivity and allows high-priority PNG override over low-priority model', () => {
    const low = makePack('low', 'java', {
      'assets/minecraft/models/block/stone.json': '{}',
      'assets/minecraft/textures/block/stone.png': new Uint8Array([1]),
      'assets/minecraft/textures/block/Stone.png': new Uint8Array([2]),
    });
    const high = makePack('high', 'java', {
      'assets/minecraft/textures/block/stone.png': new Uint8Array([9]),
    });

    const warnings = new WarningCollector();
    const index = new PackIndex([high, low], warnings);

    expect(index.findJavaFile('assets/minecraft/models/block/stone.json')?.source.key).toBe('low');
    expect(index.findJavaFile('assets/minecraft/models/block/Stone.json')).toBeUndefined();
    expect(index.findJavaTexture('block/stone')?.pack.source.key).toBe('high');
    expect(index.findJavaTexture('block/Stone')?.pack.source.key).toBe('low');
    expect(warnings.list).toHaveLength(0);
  });

  it('coalesces concurrent reads of the same pack and path and isolates separate instances', async () => {
    const packA = makePack('pack-a', 'java', {
      'assets/minecraft/models/block/cube.json': '{"ok":true}',
    });
    const readSpy = vi.spyOn(packA, 'read');

    const index1 = new PackIndex([packA], new WarningCollector());
    const [r1, r2, r3] = await Promise.all([
      index1.readJson(index1.javaPacks[0]!, 'assets/minecraft/models/block/cube.json'),
      index1.readJson(index1.javaPacks[0]!, 'assets/minecraft/models/block/cube.json'),
      index1.readBytes(index1.javaPacks[0]!, 'assets/minecraft/models/block/cube.json'),
    ]);
    expect(r1).toEqual({ ok: true });
    expect(r2).toEqual({ ok: true });
    expect(r3).toBeDefined();
    expect(readSpy).toHaveBeenCalledTimes(1);

    // New PackIndex instance does not share cache with previous instance.
    const index2 = new PackIndex([packA], new WarningCollector());
    await index2.readJson(index2.javaPacks[0]!, 'assets/minecraft/models/block/cube.json');
    expect(readSpy).toHaveBeenCalledTimes(2);
  });

  it('reports deduplicated warnings for malformed/oversized JSON and enforces warning cap', async () => {
    const pack = makePack('bad-pack', 'java', {
      'assets/minecraft/blockstates/bad.json': '{not json',
      'assets/minecraft/blockstates/huge.json': new Uint8Array(MAX_JSON_BYTES + 1),
    });

    const warnings = new WarningCollector();
    const index = new PackIndex([pack], warnings);
    const indexed = index.javaPacks[0]!;

    expect(await index.readJson(indexed, 'assets/minecraft/blockstates/bad.json')).toBeUndefined();
    expect(await index.readJson(indexed, 'assets/minecraft/blockstates/bad.json')).toBeUndefined();
    expect(await index.readJson(indexed, 'assets/minecraft/blockstates/huge.json')).toBeUndefined();

    expect(warnings.list).toHaveLength(2);
    expect(warnings.list[0]).toContain('bad-pack:assets/minecraft/blockstates/bad.json');
    expect(warnings.list[1]).toContain('exceeds size limit');

    for (let i = 0; i < MAX_WARNINGS + 50; i += 1) {
      warnings.add('cap-test', `warning #${i}`);
    }
    expect(warnings.list.length).toBe(MAX_WARNINGS + 1);
    expect(warnings.list.at(-1)).toContain('suppressed');
  });
});
