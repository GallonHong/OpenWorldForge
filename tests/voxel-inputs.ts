import { deflateSync } from 'node:zlib';

// Small, original Minecraft-shaped vectors. No external worlds in the test suite.
function nbt(little: boolean) {
  const bytes = Buffer.from;
  function int(n: number) {
    const b = Buffer.alloc(4);
    if (little) b.writeInt32LE(n);
    else b.writeInt32BE(n);
    return b;
  }
  function str(s: string) {
    const data = Buffer.from(s);
    const size = Buffer.alloc(2);
    if (little) size.writeUInt16LE(data.length);
    else size.writeUInt16BE(data.length);
    return Buffer.concat([size, data]);
  }
  const tag = (kind: number, name: string, ...parts: Buffer[]) =>
    Buffer.concat([bytes([kind]), str(name), ...parts]);
  const end = bytes([0]);
  const list = (kind: number, ...items: Buffer[]) =>
    Buffer.concat([bytes([kind]), int(items.length), ...items]);
  return { int, str, tag, end, list };
}

export function structureFixture(version?: number, material: 'oak_log' | 'glass' = 'oak_log') {
  const { int, str, tag, end, list } = nbt(true);
  const block = Buffer.concat([
    tag(8, 'name', str('minecraft:' + material)),
    material === 'glass'
      ? tag(10, 'states', end)
      : tag(10, 'states', tag(8, 'axis', str('y')), end),
    ...(version === undefined ? [] : [tag(3, 'version', int(version))]),
    end,
  ]);
  return tag(
    10,
    '',
    tag(3, 'format_version', int(1)),
    tag(9, 'size', list(3, int(3), int(1), int(1))),
    tag(9, 'structure_world_origin', list(3, int(-1), int(7), int(-1))),
    tag(
      10,
      'structure',
      tag(
        9,
        'block_indices',
        list(9, list(3, int(0), int(0), int(0)), list(3, int(-1), int(-1), int(-1))),
      ),
      tag(10, 'palette', tag(10, 'default', tag(9, 'block_palette', list(10, block)), end), end),
      end,
    ),
    end,
  );
}
export function regionFixture() {
  const { tag, int, str, end, list } = nbt(false);
  const block = (id: string) => Buffer.concat([tag(8, 'Name', str('minecraft:' + id)), end]);
  const packed = Buffer.alloc(2048);
  // A 16 x 1 x 16 sheet at local Y=3, the rest is air.
  packed.fill(0x11, 3 * 128, 4 * 128);
  const section = Buffer.concat([
    tag(1, 'Y', Buffer.from([255])),
    tag(
      10,
      'block_states',
      tag(9, 'palette', list(10, block('air'), block('stone'))),
      tag(12, 'data', int(256), packed),
      end,
    ),
    end,
  ]);
  const payload = deflateSync(
    tag(
      10,
      '',
      tag(3, 'xPos', int(-1)),
      tag(3, 'zPos', int(0)),
      tag(9, 'sections', list(10, section)),
      end,
    ),
  );
  const file = Buffer.alloc(12288);
  file.writeUInt32BE(513, 31 * 4);
  file.writeUInt32BE(1 + payload.length, 8192);
  file[8196] = 2;
  payload.copy(file, 8197);
  return file;
}
