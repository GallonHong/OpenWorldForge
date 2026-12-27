import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ZipReader, BlobReader, Uint8ArrayWriter } from '@zip.js/zip.js/lib/zip-core-native.js';
import { Int32, write } from 'nbtify';
import { expect, it, vi, beforeEach } from 'vitest';
import { DesktopWorld, frame, tileBudget, surfaceOrder } from './desktop';
import { digest } from './source';
import { inspectDistrict } from './district';
import { selectionSize, type ExtractionSelection } from './extraction';
const ipc = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: ipc, isTauri: () => true }));
const live = new AbortController().signal;
it('prioritizes the new camera region before an old indexing queue without starving distant regions', () => {
  const list: [number, number][] = [
    [-400, 0],
    [0, 0],
    [1, 0],
    [2, 0],
    [3, 0],
    [5, 0],
  ];
  let x = 12;
  const order = surfaceOrder(list, () => [x, 1]);
  expect(order.next().value).toEqual([0, 0]);
  x = 5 * 512 + 128;
  expect(order.next().value).toEqual([5, 0]);
  x = 2 * 512 + 128;
  expect(order.next().value).toEqual([2, 0]);
  expect(order.next().value).toEqual([-400, 0]);
  expect(Array.from(order)).toEqual([
    [1, 0],
    [3, 0],
  ]);
});
function file(path: string, bytes: Uint8Array) {
  return Object.defineProperty(
    new File([new Uint8Array(bytes)], path.split('/').at(-1)!),
    'webkitRelativePath',
    { value: path },
  );
}
async function source(dataVersion = 3465) {
  const level = await write(
    { Data: { DataVersion: new Int32(dataVersion), LevelName: 'Sample' } },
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
it('分层读取仅走后台只读协议，拒绝重叠或无效的区间', async () => {
  const session = await source();
  let runs = [0, -1, 0, 1, 0, 4, 6, 1];
  ipc.mockImplementation(async (cmd, body) => {
    if (cmd === 'world_close') return;
    expect(cmd).toBe('world_surface');
    expect(metadata(body).profile).toBe(true);
    const response = echo(cmd, body)!;
    if (!response.tiles) throw Error('测试响应有误');
    response.palette.push('minecraft:stone');
    Object.assign(response.tiles[4]!, {
      status: 'loaded',
      top: Array(256).fill(6),
      ids: Array(256).fill(1),
      bands: runs,
    });
    return response;
  });
  const [, , , , tile] = await session.scanWindow(-1, 0, live, true);
  expect(tile?.bands).toEqual(Int32Array.from(runs));
  expect(tile?.profilePalette?.[1]).toBe('minecraft:stone');
  runs = [0, -1, 0, 1, 0, 0, 7, 1];
  await expect(session.scanWindow(-1, 0, live, true)).rejects.toThrow('分层范围无效');
  session.close();
});
async function bedrockSession(data = Uint8Array.of(2), signal = live) {
  const root = await write(
    { StorageVersion: new Int32(10) },
    { endian: 'little', rootName: '', compression: null, bedrockLevel: false },
  );
  const level = new Uint8Array(8 + root.length);
  const header = new DataView(level.buffer);
  header.setUint32(0, 10, true);
  header.setUint32(4, root.length, true);
  level.set(root, 8);
  return DesktopWorld.open(
    [
      file('level.dat', level),
      file('db/CURRENT', new TextEncoder().encode('MANIFEST-000001\n')),
      file('db/MANIFEST-000001', Uint8Array.of(1)),
      file('db/000002.ldb', data),
    ],
    signal,
    () => {},
  );
}
it('stages a medium Bedrock DB in ordered packets no larger than 4 MiB and discards an interrupted stage', async () => {
  const controller = new AbortController();
  const db = new Uint8Array(17 * 1024 * 1024 + 1);
  const headers: unknown[][] = [];
  let interrupt = false;
  ipc.mockImplementation(async (cmd, body) => {
    if (cmd === 'world_close') return;
    expect(cmd).toBe('world_db_stage');
    const meta = metadata(body);
    headers.push(meta);
    if (meta[1] === '000002.ldb') {
      const len = new DataView(body.buffer, body.byteOffset, 4).getUint32(0, true);
      expect(body.length - 4 - len).toBeLessThanOrEqual(4 * 1024 * 1024);
      expect(meta[3]).toBe(db.length);
      if (interrupt) controller.abort();
    }
    if (meta[1] === '!commit')
      return { token: meta[0], regions: [], dimensions: [0], indexBytes: 100 };
    return null;
  });
  const s = await bedrockSession(db);
  expect(headers.filter((h) => h[1] === '000002.ldb').map((h) => h[2])).toEqual(
    [0, 4, 8, 12, 16].map((n) => n * 1024 * 1024),
  );
  expect(headers.at(-1)?.[1]).toBe('!commit');
  s.close();
  headers.length = 0;
  interrupt = true;
  await expect(bedrockSession(db, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(headers.at(-1)?.[1]).toBe('!discard');
  expect(headers.some((h) => h[1] === '!commit')).toBe(false);
}, 15000);

it('binds Bedrock review and memory to the explicit extraction mode without changing legacy frames', async () => {
  const session = await bedrockSession();
  const view = await session.jump(0, 0, false, live);
  const scope = {
    bounds: [
      [0, 0, 0],
      [1, 0, 0],
    ] as [[number, number, number], [number, number, number]],
    subtract: [],
  };
  const building = { ...scope, mode: 'building' as const, geometry: true };
  const training = { ...scope, mode: 'training' as const, geometry: true };
  const seen: unknown[] = [];
  ipc.mockImplementation(async (cmd, body) => {
    if (cmd === 'world_close') return;
    const { token, generation, extract } = metadata(body);
    seen.push(extract);
    const { mode = 'lossless', observe } = extract;
    const data = {
      mode,
      min: [0, 0, 0],
      size: [2, 1, 1],
      palette: [{ id: 'minecraft:air' }, { id: 'minecraft:stone' }],
      cells: [
        [0, 1],
        [1, 1],
      ],
      holes: [],
      ...(extract.geometry ? { restricted: [[0, '仅几何']] } : {}),
    };
    return {
      token,
      generation,
      ...(observe
        ? { observation: { Ok: { ...data, blocked: [] } } }
        : { extraction: { Ok: data } }),
    };
  });
  const strict = await session.extract(view, scope, live);
  const result = await session.extract(view, building, live);
  const other = await session.extract(view, training, live);
  const rest = await session.extract(view, { ...scope, mode: 'lossless', geometry: true }, live);
  expect(new Set([strict, result, other, rest].map((r) => r.fingerprint)).size).toBe(4);
  expect(result).toMatchObject({ mode: 'building', geometry: true, restricted: [[0, '仅几何']] });
  await expect(session.extract(view, training, live, result.fingerprint)).rejects.toThrow(
    /重新核对/,
  );
  expect((await session.observe(view, building, live)).restricted).toEqual([[0, '仅几何']]);
  expect(seen[0]).not.toHaveProperty('mode');
  expect(seen[0]).not.toHaveProperty('geometry');
  expect(seen[1]).toMatchObject({ mode: 'building', geometry: true });
  expect(seen.at(-1)).toMatchObject({ mode: 'building', geometry: true, observe: true });
  session.close();
});

it('does not restore a matching Bedrock bookmark over a browse-only chunk', async () => {
  const session = await bedrockSession();
  const { sourceId, dimension } = session.source.descriptor;
  const fingerprint = await digest(
    frame(
      { version: 1, center: [0, 0], records: [], dimension, scope: 'bedrock', content: sourceId },
      [],
    ),
  );
  ipc.mockImplementation(async (cmd, body) => {
    const result = echo(cmd, body);
    if (cmd !== 'world_surface' || !result?.tiles) return result;
    return {
      ...result,
      tiles: result.tiles.map((t) => ({
        ...t,
        status: 'loaded',
        ids: Array(256).fill(0),
        top: Array(256).fill(0),
        diagnostic: t.chunkX === 0 ? '方块实体冲突，仅可浏览' : null,
      })),
    };
  });
  const verify = (x: number) =>
    session.verifyBookmark(
      {
        version: 1,
        center: [0, 0],
        fingerprint,
        selection: {
          bounds: [
            [x, 0, 0],
            [x, 0, 0],
          ],
          subtract: [],
        },
      },
      live,
    );
  await expect(verify(0)).rejects.toThrow('仅可浏览');
  await expect(verify(16)).resolves.toBeUndefined();
  session.close();
});
it('keeps the published source through district reads even if a background scan finishes between them', async () => {
  const session = await bedrockSession();
  const view = await session.jump(0, 0, false, live);
  const scope: ExtractionSelection = {
    bounds: [
      [-80, 0, 0],
      [79, 1, 0],
    ],
    subtract: [],
  };
  const start = gate(),
    release = gate();
  const requests: number[] = [];
  ipc.mockImplementation(async (cmd, body) => {
    if (cmd === 'inspect_district') {
      expect(body.tiles).toHaveLength(2);
      return { items: [], known: 320, holes: 0, blocked: 0, overlap: 4, tiles: 2 };
    }
    if (cmd !== 'world_window') return echo(cmd, body);
    const { generation, token, extract } = metadata(body);
    requests.push(extract.generation);
    if (requests.length === 1) {
      start.resolve();
      await release.promise;
    }
    const size = selectionSize(extract);
    const data = {
      min: extract.bounds[0],
      size,
      palette: [{ id: 'minecraft:air' }],
      cells: Array.from({ length: size[0] * size[1] * size[2] }, (_, i) => [i, 0]),
      holes: [],
      blocked: [],
    };
    return { generation, token, observation: { Ok: data } };
  });
  const before = session.stats();
  const pending = inspectDistrict(session, view, scope, live, () => {});
  await start.promise;
  await session.scanWindow(1000, -1000, live);
  release.resolve();
  expect((await pending).district.known).toBe(320);
  expect(session.stats()).toEqual(before);
  expect(requests).toHaveLength(2);
  expect(requests[0]).toBe(requests[1]);
  session.close();
});

it('isolates surface scans, including cancellation and closing, from interactive generations', async () => {
  const session = await source();
  const original = await session.jump(0, 0, false, live);
  const hold = gate(),
    started = gate();
  ipc.mockImplementationOnce(async (cmd, body) => {
    expect(cmd).toBe('world_surface');
    started.resolve();
    await hold.promise;
    return echo(cmd, body);
  });
  const scan = session.scanWindow(30_000_008, -30_000_008, live);
  await started.promise;
  const next = await session.jump(128, 128, false, live);
  expect(next.tiles).toHaveLength(original.tiles.length + 9);
  const before = session.stats();
  hold.resolve();
  expect((await scan)[4]).toMatchObject({ chunkX: 1875000, chunkZ: -1875000 });
  expect(session.stats()).toEqual(before);
  const controller = new AbortController();
  ipc.mockImplementationOnce(async (cmd, bytes) => {
    controller.abort();
    return echo(cmd, bytes);
  });
  await expect(session.scanWindow(0, 0, controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(ipc).toHaveBeenCalledWith('world_surface_cancel', expect.anything());
  expect(ipc).not.toHaveBeenCalledWith('world_cancel', expect.anything());
  session.close();
  await expect(session.scanWindow(0, 0, live)).rejects.toMatchObject({ name: 'AbortError' });
});

it('enumerates real slots in negative regions and awaits the caller before indexing the next region', async () => {
  const level = await write(
    { Data: { DataVersion: new Int32(3465) } },
    { rootName: '', endian: 'big', compression: 'gzip' },
  );
  const region = (rx: number, marker: number) => {
    const bytes = new Uint8Array(12288);
    new DataView(bytes.buffer).setUint32(1023 * 4, 513);
    bytes[9000] = marker;
    return file(`dimensions/minecraft/overworld/region/r.${rx}.-1.mca`, bytes);
  };
  const second = region(0, 2);
  const spy = vi.spyOn(second, 'slice');
  const session = await DesktopWorld.open(
    [file('level.dat', level), region(-1, 1), second],
    live,
    () => {},
  );
  const hold = gate(),
    started = gate();
  const pending = session.surfaceIndex(live, async (r) => {
    if (r.region[0] === -1) {
      started.resolve();
      await hold.promise;
    }
  });
  await started.promise;
  expect(spy).not.toHaveBeenCalled();
  hold.resolve();
  const list = await pending;
  expect(list.map((r) => r.chunks)).toEqual([[[-1, -1]], [[31, -1]]]);
  expect(list[0]!.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  const changed = await DesktopWorld.open(
    [file('level.dat', level), region(-1, 3), second],
    live,
    () => {},
  );
  expect(await changed.verifySurfaceRegion(list[0]!, live)).toBe(false);
  expect(await changed.verifySurfaceRegion(list[1]!, live)).toBe(true);
  const stop = new AbortController();
  await expect(changed.surfaceIndex(stop.signal, () => stop.abort())).rejects.toMatchObject({
    name: 'AbortError',
  });
  session.close();
  changed.close();
});

it('forwards slice height and retains the active window when a flight has no visible mesh', async () => {
  const session = await source();
  await session.jump(0, 0, false, live);
  const before = session.stats();
  ipc.mockImplementationOnce(async (cmd, body) => {
    expect(metadata(body)).toMatchObject({ mesh: true, meshY: 47, keepOnEmpty: true });
    return { ...echo(cmd, body), meshError: '剖层为空' };
  });
  await expect(session.jump(128, 0, true, live, 47, true)).rejects.toThrow('剖层为空');
  expect(session.stats().tiles).toBe(before.tiles);
  session.close();
});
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
it.each([3465, 1139, 1241, 1343])(
  'sends only Java lossless geometry, preserving source DataVersion %i',
  async (dataVersion) => {
    const session = await source(dataVersion);
    const view = await session.jump(0, 0, false, live);
    const scope = {
      bounds: [
        [0, 0, 0],
        [0, 0, 0],
      ] as [[number, number, number], [number, number, number]],
      subtract: [],
      geometry: true,
    };
    for (const mode of ['building', 'training'] as const)
      await expect(session.extract(view, { ...scope, mode }, live)).rejects.toThrow(/Java/);
    ipc.mockImplementationOnce(async (cmd, body) => {
      const { token, generation, extract } = metadata(body);
      expect(cmd).toBe('world_window');
      expect(extract).toMatchObject({ geometry: true, mode: 'lossless' });
      return {
        token,
        generation,
        extraction: {
          Ok: {
            min: [0, 0, 0],
            size: [1, 1, 1],
            palette: [{ id: 'minecraft:air' }, { id: 'minecraft:stone' }],
            cells: [[0, 1]],
            holes: [],
            mode: 'lossless',
            restricted: [[0, '不可迁移']],
          },
        },
      };
    });
    expect(await session.extract(view, { ...scope, mode: 'lossless' }, live)).toMatchObject({
      dataVersion,
      source: session.source.descriptor,
      geometry: true,
      mode: 'lossless',
      restricted: [[0, '不可迁移']],
    });
    session.close();
  },
);
