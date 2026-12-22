import { crc32, deflateSync, deflateRawSync } from 'node:zlib';

// Generate an original 2x2 checker texture and a single-entry archive in memory.
function number(n: number) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}
function chunk(key: string, data: Buffer) {
  const section = Buffer.concat([Buffer.from(key), data]);
  return Buffer.concat([number(data.length), section, number(crc32(section))]);
}
export function textureArchive(path: string, channel: number, broken = false) {
  const pixel = (n: number) => [
    channel === 0 ? n : 15,
    channel === 1 ? n : 15,
    channel === 2 ? n : 15,
    255,
  ];
  const png = broken
    ? Buffer.from('invalid')
    : Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', Buffer.concat([number(2), number(2), Buffer.from([8, 6, 0, 0, 0])])),
        chunk(
          'IDAT',
          deflateSync(
            Buffer.from([0, ...pixel(255), ...pixel(128), 0, ...pixel(128), ...pixel(255)]),
          ),
        ),
        chunk('IEND', Buffer.alloc(0)),
      ]);
  const name = Buffer.from(path);
  const packed = deflateRawSync(png);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc32(png), 14);
  local.writeUInt32LE(packed.length, 18);
  local.writeUInt32LE(png.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  local.copy(central, 6, 4, 30);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + packed.length, 16);
  return Buffer.concat([local, name, packed, central, name, end]);
}
