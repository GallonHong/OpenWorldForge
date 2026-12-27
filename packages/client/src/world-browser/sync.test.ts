import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import { writeWorldFixture } from '../../../../tests/world-browser-fixtures';
import { openWorldSource } from './source';
import { comparisonDigest } from './desktop';
import { type ComparedWorld, applyComparison } from './sync';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }));

it('rechecks all compared records before migration even when names, lengths and dates are identical', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'owf-sync-'));
  const signal = new AbortController().signal;
  try {
    const root = join(tmp, 'fixture');
    await writeWorldFixture(root, 1024);
    const asFile = (name: string, b: Buffer) =>
      Object.defineProperty(
        new File([new Uint8Array(b)], name.split('/').at(-1)!, { lastModified: 123 }),
        'webkitRelativePath',
        { value: 'root/' + name },
      );
    const level = asFile('level.dat', await readFile(join(root, 'level.dat')));
    const region = 'region/r.0.0.mca';
    const bytes = await readFile(join(root, region));
    const source = await openWorldSource([level, asFile(region, bytes)], signal);
    const before = await comparisonDigest(await source.readWindow(8, 8, signal));
    const i = bytes.indexOf('minecraft:diamond_block');
    expect(i).toBeGreaterThan(8192);
    bytes.write('minecraft:emerald_block', i);
    const sourceFiles = [level, asFile(region, bytes)];
    const fresh = await openWorldSource(sourceFiles, signal);
    expect(source.descriptor.sourceId).toBe(fresh.descriptor.sourceId);
    const job = {
      review: { conflicts: [] },
      session: { sourceFiles, source },
      compared: [[8, 8, before]],
    } as unknown as ComparedWorld;
    await expect(applyComparison(job, [], signal)).rejects.toThrow('复核期间区块 0, 0');
    expect(invoke).not.toHaveBeenCalled();
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
