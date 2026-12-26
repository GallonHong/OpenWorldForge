import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, vi, expect } from 'vitest';
import { writeExtractionFixture } from '../../../../tests/world-extraction-fixture';
import { DesktopWorld } from './desktop';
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
