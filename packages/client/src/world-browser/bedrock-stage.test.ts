import { randomFillSync } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { write, Int32 } from 'nbtify';
import { afterEach, it, expect, vi } from 'vitest';
import { compressedDbPart, DesktopWorld } from './desktop';
import { openWorldSource, sourceLimits } from './source';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }));
afterEach(() => {
  vi.unstubAllGlobals();
  invoke.mockReset();
});

const part = sourceLimits.dbPart;
it('falls back before sending noisy, short or unsupported data and propagates cancellation', async () => {
  const ctrl = new AbortController();
  const data = new Uint8Array(part);
  const pack = (bytes: Uint8Array) => compressedDbPart(bytes, ctrl.signal);
  expect(await pack(data.subarray(0, 65536))).toBeUndefined();
  expect(await pack(randomFillSync(new Uint8Array(256 * 1024)))).toBeUndefined();
  const job = pack(data);
  ctrl.abort();
  await expect(job).rejects.toMatchObject({ name: 'AbortError' });
  for (const impl of [
    undefined,
    class {
      constructor() {
        throw Error('unsupported codec');
      }
    },
  ]) {
    vi.stubGlobal('CompressionStream', impl);
    expect(await compressedDbPart(data, new AbortController().signal)).toBeUndefined();
  }
});

// A fake host checks only the IPC framing here. The Rust test covers actual
// LevelDB batches and the full desktop LOD fixture covers this wire end to end.
async function fixture() {
  const nbt = await write(
    {
      LevelName: 'Stage',
      StorageVersion: new Int32(10),
      SpawnX: new Int32(0),
      SpawnZ: new Int32(0),
    },
    { rootName: '', endian: 'little', compression: null, bedrockLevel: false },
  );
  const level = new Uint8Array(8 + nbt.length);
  const h = new DataView(level.buffer);
  h.setUint32(0, 10, true);
  h.setUint32(4, nbt.length, true);
  level.set(nbt, 8);
  const bytes = new Uint8Array(sourceLimits.dbIpc + 65536);
  randomFillSync(bytes.subarray(part, 2 * part));
  const files = [
    ['level.dat', level],
    ['db/CURRENT', 'MANIFEST-000001\n'],
    ['db/MANIFEST-000001', '1'],
    ['db/000002.log', bytes],
  ] as const;
  return {
    bytes,
    files: files.map(([path, data]) =>
      Object.defineProperty(
        new File([data], path.split('/').at(-1)!, { lastModified: 100 }),
        'webkitRelativePath',
        { value: 'world/' + path },
      ),
    ),
  };
}
function host(
  onData: (offset: number, total: number, raw: Uint8Array, compressed: boolean) => void,
) {
  const events: string[] = [];
  invoke.mockImplementation(async (command: string, frame: Uint8Array) => {
    if (command !== 'world_db_stage') {
      events.push(command);
      return null;
    }
    const end = 4 + new DataView(frame.buffer, frame.byteOffset).getUint32(0, true);
    const [generation, name, offset, total, length, codec] = JSON.parse(
      new TextDecoder().decode(frame.subarray(4, end)),
    );
    events.push(name);
    if (name === '!commit')
      return { token: generation, regions: [[0, 0]], dimensions: [0], indexBytes: 1 };
    if (name === '000002.log') {
      const payload = frame.subarray(end);
      expect(payload.length).toBeLessThanOrEqual(part);
      const plain = codec ? inflateSync(payload) : payload;
      if (codec) {
        expect(codec).toBe('zlib');
        expect(plain.length).toBe(length);
        expect(payload.length).toBeLessThan(length);
      }
      onData(offset, total, plain, !!codec);
    }
    return null;
  });
  return events;
}
it('sends mixed parts once at original offsets and keeps the in-memory source identity', async () => {
  const { files, bytes } = await fixture();
  const ctrl = new AbortController();
  const original = await openWorldSource(files, ctrl.signal);
  const modes: boolean[] = [];
  let next = 0;
  const events = host((offset, total, data, compressed) => {
    expect(offset).toBe(next);
    expect(total).toBe(bytes.length);
    expect(Buffer.compare(data, bytes.subarray(offset, offset + data.length))).toBe(0);
    next += data.length;
    modes.push(compressed);
  });
  const world = await DesktopWorld.open(files, ctrl.signal, () => {});
  expect(next).toBe(bytes.length);
  expect(modes).toEqual([true, false, true, true, false]);
  expect(events[0]).toBe('!begin');
  expect(events.at(-1)).toBe('!commit');
  expect(world.source.descriptor.sourceId).toBe(original.descriptor.sourceId);
  world.close();
});

it.each(['cancel', 'reject'])(
  'discards a staged upload on %s without retrying raw',
  async (mode) => {
    const { files } = await fixture();
    const ctrl = new AbortController();
    const events = host((_offset, _total, _bytes, compressed) => {
      expect(compressed).toBe(true);
      if (mode === 'cancel') ctrl.abort();
      else throw Error('rejected by host');
    });
    await expect(DesktopWorld.open(files, ctrl.signal, () => {})).rejects.toThrow(
      mode === 'cancel' ? /abort/i : /rejected by host/,
    );
    expect(events.filter((e) => e === '000002.log')).toHaveLength(1);
    expect(events.includes('world_cancel')).toBe(mode === 'cancel');
    expect(events).not.toContain('!commit');
    expect(events.at(-1)).toBe('!discard');
  },
);

it('discards every part when a second read of the same-size source differs', async () => {
  const { files } = await fixture();
  const log = files.find((f) => f.name === '000002.log')!;
  const read = log.slice.bind(log);
  let reads = 0;
  vi.spyOn(log, 'slice').mockImplementation((start, end) => {
    const blob = read(start, end);
    return ++reads === 2 ? new Blob([new Uint8Array([1]), blob.slice(1)]) : blob;
  });
  const events = host(() => {});
  await expect(DesktopWorld.open(files, new AbortController().signal, () => {})).rejects.toThrow(
    /变化/,
  );
  expect(reads).toBe(2);
  expect(events.filter((e) => e === '000002.log')).toHaveLength(5);
  expect(events).not.toContain('!commit');
  expect(events.at(-1)).toBe('!discard');
});
