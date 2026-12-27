import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, vi, expect } from 'vitest';
import { writeExtractionFixture } from '../../../../tests/world-extraction-fixture';
import { writeWorldFixture } from '../../../../tests/world-browser-fixtures';
import { DesktopWorld } from './desktop';
import { groupBounds } from '../groups';
import {
  parseBookmark,
  selectionSize,
  validateExtraction,
  type ExtractionSelection,
} from './extraction';

const ipc = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: ipc, isTauri: () => true }));

const selection: ExtractionSelection = {
  bounds: [
    [-2, 64, 510],
    [2, 65, 514],
  ],
  subtract: [
    [
      [0, 65, 512],
      [0, 65, 512],
    ],
  ],
};
const extracted = {
  min: selection.bounds[0],
  size: selectionSize(selection),
  cells: Array.from({ length: 50 }, (_, i): [number, number] => [i, Number(i < 25)]).filter(
    ([i]) => i !== 37,
  ),
  holes: [37],
  palette: [{ id: 'minecraft:air' }, { id: 'minecraft:stone' }],
};

it('scans beyond 3x3 without changing the active view and fingerprints a changed far chunk', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'owf-district-'));
  const savedFrames = process.env.OWF_DISTRICT_FRAMES;
  const signal = new AbortController().signal;
  const street: ExtractionSelection = {
    bounds: [
      [-32, 64, -16],
      [31, 65, 15],
    ],
    subtract: [
      [
        [0, 65, 0],
        [0, 65, 0],
      ],
    ],
  };
  const old = {
    bounds: [
      [0, 64, 0],
      [0, 64, 0],
    ],
    subtract: [],
  } satisfies ExtractionSelection;
  const requests = new Map<string, Uint8Array>();
  let cancel: AbortController | undefined;
  ipc.mockReset().mockImplementation(async (cmd, body) => {
    if (cmd === 'world_close' || cmd === 'world_cancel') return;
    const length = new DataView(body.buffer, body.byteOffset).getUint32(0, true);
    const meta = JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + length)));
    const common = { token: meta.token, generation: meta.generation };
    if (cmd === 'world_open') {
      requests.set('open', body);
      return { token: meta.generation, indexBytes: 0, regions: [], dimensions: [0] };
    }
    if (!meta.extract) {
      expect(meta.center).toEqual([0, 0]);
      requests.set('view', body);
      return {
        ...common,
        palette: [],
        tiles: Array.from({ length: 9 }, (_, i) => ({
          chunkX: (i % 3) - 1,
          chunkZ: Math.floor(i / 3) - 1,
          status: 'ungenerated',
          ids: [],
          top: [],
        })),
      };
    }
    const palette = [{ id: 'minecraft:air' }, { id: 'minecraft:stone' }];
    if (!meta.district) {
      return {
        ...common,
        extraction: {
          Ok: { palette, min: old.bounds[0], size: [1, 1, 1], cells: [[0, 1]], holes: [] },
        },
      };
    }
    if (meta.prepareGroup) {
      expect(meta.extract).toMatchObject({
        observe: true,
        geometry: true,
        mode: 'lossless',
        subtract: [],
        bounds: street.bounds,
      });
      expect(meta.district).toHaveLength(2);
      cancel?.abort();
      return {
        ...common,
        observation: {
          Ok: {
            palette,
            min: street.bounds[0],
            size: [64, 2, 32],
            mode: 'lossless',
            holes: [],
            blocked: [],
            cells: Array.from({ length: 4096 }, (_, i) => [i, Number(i < 2048)]),
          },
        },
      };
    }
    requests.set('district', body);
    expect(meta.records).toHaveLength(9);
    expect(meta.district.map(([at]: [number[], number]) => at)).toEqual([
      [-2, -1],
      [-2, 0],
    ]);
    cancel?.abort();
    return {
      ...common,
      extraction: {
        Ok: {
          palette,
          min: street.bounds[0],
          size: [64, 2, 32],
          cells: Array.from({ length: 4096 }, (_, i) => [i, Number(i < 2048)]).filter(
            ([i]) => i !== 3104,
          ),
          holes: [3104],
        },
      },
    };
  });
  try {
    const root = join(folder, 'fixture');
    await writeWorldFixture(root, 1024);
    const paths = [
      'level.dat',
      ...(await readdir(join(root, 'region'))).map((name) => 'region/' + name),
    ];
    async function open(mode: 'original' | 'changed' | 'absent') {
      const files = await Promise.all(
        paths.map(async (path) => {
          const bytes = await readFile(join(root, path));
          if (path === 'region/r.-1.0.mca') {
            // Chunk (-2,0) is outside the visible (-1..1) window. Same length and mtime.
            const slot = 30;
            if (mode === 'absent') bytes.writeUInt32BE(0, slot * 4);
            if (mode === 'changed') {
              const pos = bytes.indexOf('minecraft:stone', (slot + 2) * 4096);
              expect(pos).toBeGreaterThan(0);
              bytes.write('minecraft:glass', pos);
            }
          }
          return Object.defineProperty(
            new File([new Uint8Array(bytes)], path.split('/').at(-1)!, { lastModified: 123 }),
            'webkitRelativePath',
            { value: 'root/' + path },
          );
        }),
      );
      return DesktopWorld.open(files, signal, () => {});
    }
    const session = await open('original');
    const view = await session.jump(0, 0, false, signal);
    const before = session.stats();
    const result = await session.extract(view, street, signal);
    expect(result.cells).toHaveLength(4095);
    expect(session.stats()).toEqual(before);
    const saved = parseBookmark(
      JSON.stringify({
        version: 1,
        selection: street,
        center: view.center,
        fingerprint: result.fingerprint,
      }),
    );
    await session.verifyBookmark(saved, signal);
    if (savedFrames)
      for (const [key, bytes] of requests) {
        await writeFile(join(savedFrames, key + '.bin'), bytes, { flag: 'wx' });
      }
    const n = ipc.mock.calls.length;
    expect(await session.prepareGroup(view, old.bounds, signal)).toBeUndefined();
    expect(ipc.mock.calls.length).toEqual(n);
    const proof = await session.prepareGroup(view, street.bounds, signal);
    expect(proof?.slice(0, 2)).toEqual(session.editorKey(view));
    expect(proof?.[2]).toBeGreaterThan(session.editorKey(view)[1]);
    cancel = new AbortController();
    await expect(session.prepareGroup(view, street.bounds, cancel.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    cancel = new AbortController();
    await expect(session.extract(view, street, cancel.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(ipc).toHaveBeenCalledWith('world_cancel', expect.anything());
    expect((await session.extract(view, old, signal)).cells).toEqual([[0, 1]]);
    session.close();
    const changed = await open('changed');
    await expect(changed.verifyBookmark(saved, signal)).rejects.toThrow(/不匹配/);
    changed.close();
    const absent = await open('absent');
    await expect(absent.verifyBookmark(saved, signal)).rejects.toThrow(/补读失败/);
    absent.close();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

it('validates bounded selections, rejects duplicate air/hole slots and incomplete responses', () => {
  validateExtraction(extracted, selection);
  expect(() => validateExtraction({ ...extracted, holes: [0] }, selection)).toThrow(/不完整/);
  expect(() => validateExtraction({ ...extracted, holes: [] }, selection)).toThrow(/不完整/);
  expect(() => validateExtraction({ ...extracted, entities: [[37, 'abc']] }, selection)).toThrow(
    /不完整/,
  );
  expect(() =>
    selectionSize({
      subtract: [],
      bounds: [
        [0, 0, 0],
        [45, 200, 45],
      ],
    }),
  ).toThrow(/65,536/);
  expect(() => parseBookmark('{"version":1}')).toThrow(/损坏/);
});

it('W07 reads all four real region records, accepts relocated input and rejects same-name changed data after eviction', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'owf-window-'));
  const signal = new AbortController().signal;
  ipc.mockImplementation(async (cmd, body) => {
    if (cmd === 'world_close') return;
    const count = new DataView(body.buffer, body.byteOffset).getUint32(0, true);
    const meta = JSON.parse(new TextDecoder().decode(body.subarray(4, count + 4)));
    if (cmd === 'world_open')
      return { token: meta.generation, indexBytes: 0, regions: [], dimensions: [0] };
    const [cx, cz] = meta.center;
    if (meta.extract) {
      expect(meta.records.map((r: [number[], number]) => r[0])).toEqual([
        [-1, 31],
        [0, 31],
        [-1, 32],
        [0, 32],
      ]);
      expect(meta.extract.subtract).toEqual(selection.subtract);
      return { token: meta.token, generation: meta.generation, extraction: { Ok: extracted } };
    }
    return {
      token: meta.token,
      generation: meta.generation,
      palette: [],
      tiles: Array.from({ length: 9 }, (_, i) => ({
        chunkX: cx + (i % 3) - 1,
        chunkZ: cz + Math.floor(i / 3) - 1,
        status: 'ungenerated',
        top: [],
        ids: [],
      })),
    };
  });
  async function open(dir: string, changed = false) {
    const root = join(folder, dir);
    await writeExtractionFixture(root, changed);
    const paths = [
      'level.dat',
      ...(await readdir(join(root, 'region'))).map((name) => 'region/' + name),
    ];
    const files = await Promise.all(
      paths.map(async (path) =>
        Object.defineProperty(
          new File([new Uint8Array(await readFile(join(root, path)))], path.split('/').at(-1)!, {
            lastModified: dir === 'moved' ? 123 : 456,
          }),
          'webkitRelativePath',
          { value: dir + '/' + path },
        ),
      ),
    );
    return DesktopWorld.open(files, signal, () => {});
  }
  try {
    const session = await open('original');
    const view = await session.jump(0, 512, false, signal);
    const copy = await session.extract(view, selection, signal);
    const saved = parseBookmark(
      JSON.stringify({ version: 1, center: view.center, selection, fingerprint: copy.fingerprint }),
    );
    for (let n = 1; n <= 10; n++) await session.jump(n * 512, 0, false, signal);
    expect(session.stats().tileEvictions).toBeGreaterThan(0);
    await expect(session.extract(view, selection, signal)).rejects.toThrow(/过期/);
    session.close();
    const moved = await open('moved');
    await moved.verifyBookmark(saved, signal);
    const next = await moved.jump(...saved.center, false, signal);
    expect(
      (await moved.extract(next, saved.selection, signal, saved.fingerprint)).fingerprint,
    ).toBe(copy.fingerprint);
    moved.close();
    const changed = await open('replacement', true);
    await expect(changed.verifyBookmark(saved, signal)).rejects.toThrow(/不匹配/);
    changed.close();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

it('covers both the original group and the rotated destination at negative chunk edges', () => {
  expect(
    groupBounds(
      {
        action: 'group',
        op: { kind: 'transform', delta: [-4, 2, 6], rotation: 270, id: 1, copy: false },
      },
      [
        [-15, 64, 0],
        [2, 68, 3],
      ],
    ),
  ).toEqual([
    [-19, 64, 0],
    [2, 70, 23],
  ]);
});
