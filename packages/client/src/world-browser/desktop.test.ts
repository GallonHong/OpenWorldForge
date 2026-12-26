import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ZipReader, BlobReader, Uint8ArrayWriter } from '@zip.js/zip.js/lib/zip-core-native.js';
import { Int32, write } from 'nbtify';
import { expect, it, vi, beforeEach } from 'vitest';
import { DesktopWorld, tileBudget } from './desktop';
const ipc = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: ipc, isTauri: () => true }));
const live = new AbortController().signal;
function file(path: string, bytes: Uint8Array) {
  return Object.defineProperty(
    new File([new Uint8Array(bytes)], path.split('/').at(-1)!),
    'webkitRelativePath',
    { value: path },
  );
}
async function source() {
  const level = await write(
    { Data: { DataVersion: new Int32(3465), LevelName: 'Sample' } },
    { rootName: '', endian: 'big', compression: 'gzip' },
  );
  return DesktopWorld.open(
    [file('level.dat', level), file('region/r.0.0.mca', new Uint8Array(8192))],
    live,
    () => {},
  );
}
function metadata(bytes: Uint8Array) {
  const count = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + count)));
}
function echo(command: string, body: Uint8Array) {
  if (command === 'world_cancel' || command === 'world_close') return;
  const { generation, token, center } = metadata(body);
  if (command === 'world_open')
    return { token: generation, indexBytes: 0, regions: [], dimensions: [0] };
  return {
    generation,
    token,
    tiles: Array.from({ length: 9 }, (_, n) => ({
      chunkX: center[0] + (n % 3) - 1,
      chunkZ: center[1] + Math.floor(n / 3) - 1,
      status: 'ungenerated',
      ids: [],
      top: [],
    })),
    palette: ['minecraft:air'],
  };
}
beforeEach(() => {
  ipc.mockReset().mockImplementation(async (cmd, bytes) => echo(cmd, bytes));
});
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
it('ignores a late native reply, sends cancellation and bounds the live tile payloads', async () => {
  const session = await source();
  const wait = gate();
  const stale = gate();
  ipc.mockImplementationOnce(async (cmd, bytes) => {
    wait.resolve();
    await stale.promise;
    return echo(cmd, bytes);
  });
  const old = session.jump(0, 0, true, live);
  await wait.promise;
  await session.jump(512, 512, true, live);
  stale.resolve();
  await expect(old).rejects.toThrow(/过期/);
  expect(session.stats().tiles).toBe(9);
  const ctrl = new AbortController();
  ipc.mockImplementationOnce(async (cmd, bytes) => {
    ctrl.abort();
    return echo(cmd, bytes);
  });
  await expect(session.jump(-1, 0, true, ctrl.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(ipc).toHaveBeenCalledWith(
    'world_cancel',
    expect.objectContaining({ generation: expect.any(Number) }),
  );
  for (let i = 0; i < 20; i++) {
    const view = await session.jump(i * 512, 0, false, live);
    expect(view.tiles.length).toBeLessThanOrEqual(tileBudget);
  }
  expect(session.stats().tileEvictions).toBeGreaterThan(0);
  session.close();
  await expect(session.jump(0, 0, false, live)).rejects.toThrow(/关闭|结束/);
});
it('rejects mismatched source tokens and coordinates before publishing a cache entry', async () => {
  const session = await source();
  ipc.mockImplementationOnce(async (cmd, bytes) => ({ ...echo(cmd, bytes), token: 0 }));
  await expect(session.jump(0, 0, false, live)).rejects.toThrow(/过期/);
  ipc.mockImplementationOnce(async (cmd, bytes) => {
    const reply = echo(cmd, bytes);
    return { ...reply, tiles: reply!.tiles!.reverse() };
  });
  await expect(session.jump(0, 0, false, live)).rejects.toThrow(/无效/);
  expect(session.stats().tiles).toBe(0);
  session.close();
});

// Optional cross-language verification: only the transport is stubbed. Replay these
// exact frontend requests with crates/session/tests/world_browser.rs in a fresh target folder.
const base = process.env.OWF_WORLD_BROWSER_SAMPLE,
  frames = process.env.OWF_WORLD_BROWSER_FRAMES;
if (base && frames)
  it.each(['Harbor', 'Modern'])(
    'captures real source requests from %s for Rust replay',
    async (name) => {
      const world = join(base, 'Riverbend-' + name);
      const root = world + '-Java';
      const java = [
        'level.dat',
        ...readdirSync(join(root, 'region')).map((s) => 'region/' + s),
      ].map((p) => file(p, readFileSync(join(root, p))));
      const archive = file(name + '.mcworld', readFileSync(world + '.mcworld'));
      const directory: File[] = [];
      const reader = new ZipReader(new BlobReader(archive), { useWebWorkers: false });
      for (const entry of await reader.getEntries()) {
        if (!entry.directory)
          directory.push(
            file('world/' + entry.filename, await entry.getData(new Uint8ArrayWriter())),
          );
      }
      await reader.close();
      for (const [kind, files] of [
        ['java', java],
        ['mcworld', [archive]],
        ['bedrock_dir', directory],
      ] as const) {
        ipc.mockImplementation(async (cmd, body) => {
          if (body instanceof Uint8Array)
            writeFileSync(join(frames, name + '-' + kind + '-' + cmd + '.bin'), body, {
              flag: 'wx',
            });
          return echo(cmd, body);
        });
        const session = await DesktopWorld.open(files, live, () => {});
        expect(session.source.descriptor.platform).toBe(kind);
        await session.jump(...session.source.spawn, true, live);
        session.close();
      }
    },
  );
