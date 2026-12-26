import {
  chunkKey,
  locateWorldCoord,
  type ChunkTileStatus,
  type ExtractionSelection,
} from '../../../../packages/client/src/world-browser';

export type Pair = readonly [number, number];
export interface MapTile {
  chunkX: number;
  chunkZ: number;
  status: ChunkTileStatus;
  blocks?: readonly string[];
  top?: readonly number[];
  colors?: readonly string[];
  diagnostic?: string;
}
export const boundary = 29_999_984;
export const clamp = (n: number) => Math.max(-boundary, Math.min(boundary, Math.round(n))) || 0;
const air = -2147483648;
export const legend = {
  land: ['陆地', '#799660'],
  water: ['水面', '#3f76e4'],
  empty: ['空白', '#c1c7cf'],
  unread: ['尚未读', '#394553'],
  outside: ['未索引', '#171c24'],
  ungenerated: ['未生成', '#5f626e'],
  corrupted: ['读取失败', '#d46561'],
  unsupported: ['不支持', '#cb9240'],
} as const;

export function readPoint(
  [x, z]: Pair,
  tiles: ReadonlyMap<string, MapTile>,
  regions: ReadonlySet<string>,
) {
  const { chunkX, chunkZ, regionX, regionZ } = locateWorldCoord(x, z);
  const tile = tiles.get(chunkKey(chunkX, chunkZ));
  const offset = x - chunkX * 16 + 16 * (z - chunkZ * 16);
  const top = tile?.top?.[offset];
  const color = tile?.colors?.[offset];
  let label: string;
  if (!tile) label = regions.has(chunkKey(regionX, regionZ)) ? '尚未读' : '未索引';
  else if (tile.status === 'evicted') label = '已回收 · 待读取';
  else if (tile.status !== 'loaded') label = legend[tile.status][0];
  else if (top === air) label = '空白';
  else if (top === undefined || !Number.isFinite(top)) label = '尚未读';
  else label = 'Y ' + top + (color?.toLowerCase() === legend.water[1] ? ' · 水面' : '');
  const id = tile?.blocks?.[offset];
  if (id && top !== air) label += ' · ' + id;
  return { label, chunkX, chunkZ, regionX, regionZ, diagnostic: tile?.diagnostic };
}

// Tiles are immutable snapshots. Dropping the host's tile also releases its raster.
const pixels = new WeakMap<MapTile, HTMLCanvasElement>();
function raster(tile: MapTile) {
  let image = pixels.get(tile);
  if (image) return image;
  image = document.createElement('canvas');
  image.width = image.height = 16;
  const c = image.getContext('2d')!;
  for (let i = 0; i < 256; i++) {
    const top = tile.top?.[i],
      color = tile.colors?.[i];
    c.fillStyle =
      top === air
        ? legend.empty[1]
        : top !== undefined && color && /^#[\da-f]{6}$/i.test(color)
          ? color
          : legend.unread[1];
    c.fillRect(i % 16, Math.floor(i / 16), 1, 1);
  }
  pixels.set(tile, image);
  return image;
}

export function drawOverview(
  canvas: HTMLCanvasElement,
  center: Pair,
  scale: number,
  regions: ReadonlySet<string>,
  tiles: readonly MapTile[],
  spawn: Pair,
  marks?: ExtractionSelection,
  rubber?: [Pair, Pair],
) {
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  if (!w || !h) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.round(w * ratio),
    height = Math.round(h * ratio);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const c = canvas.getContext('2d')!;
  c.setTransform(ratio, 0, 0, ratio, 0, 0);
  c.imageSmoothingEnabled = false;
  c.fillStyle = legend.outside[1];
  c.fillRect(0, 0, w, h);
  const x0 = center[0] + 0.5 - w / (2 * scale),
    z0 = center[1] + 0.5 - h / (2 * scale);
  const px = (x: number) => (x - x0) * scale,
    py = (z: number) => (z - z0) * scale;
  const endX = x0 + w / scale,
    endZ = z0 + h / scale;
  // Scan only visible grid positions, never the world's full bounding box.
  for (let rz = Math.floor(z0 / 512); rz <= Math.floor(endZ / 512); rz++) {
    for (let rx = Math.floor(x0 / 512); rx <= Math.floor(endX / 512); rx++) {
      if (!regions.has(chunkKey(rx, rz))) continue;
      const x = px(rx * 512),
        y = py(rz * 512),
        edge = 512 * scale;
      c.fillStyle = legend.unread[1];
      c.fillRect(x, y, edge, edge);
      c.strokeStyle = '#637486';
      c.strokeRect(x, y, edge, edge);
      if (edge >= 112) {
        c.fillStyle = '#b4bfce';
        c.font = '11px Consolas, monospace';
        c.fillText('R ' + rx + ', ' + rz, x + 6, y + 15);
      }
    }
  }
  const edge = scale * 16;
  for (const tile of tiles) {
    const x = px(tile.chunkX * 16),
      y = py(tile.chunkZ * 16);
    if (x + edge <= 0 || x >= w || y + edge <= 0 || y >= h) continue;
    if (tile.status === 'loaded') c.drawImage(raster(tile), x, y, edge, edge);
    else {
      const status = tile.status === 'evicted' ? 'unread' : tile.status;
      c.fillStyle = legend[status][1];
      c.fillRect(x, y, edge, edge);
      if (edge >= 24 && (status === 'unsupported' || status === 'corrupted')) {
        c.fillStyle = '#16191f';
        c.font = 'bold 13px sans-serif';
        c.fillText(status === 'unsupported' ? '?' : '!', x + edge / 2 - 3, y + edge / 2 + 5);
      }
    }
  }
  const step = scale >= 2 ? 16 : scale >= 0.25 ? 128 : 512;
  c.beginPath();
  for (let x = Math.ceil(x0 / step) * step; x <= endX; x += step) {
    c.moveTo(px(x), 0);
    c.lineTo(px(x), h);
  }
  for (let z = Math.ceil(z0 / step) * step; z <= endZ; z += step) {
    c.moveTo(0, py(z));
    c.lineTo(w, py(z));
  }
  c.strokeStyle = '#b9d5fa24';
  c.lineWidth = 1;
  c.stroke();
  const sx = px(spawn[0] + 0.5),
    sy = py(spawn[1] + 0.5);
  if (sx >= 0 && sx < w && sy >= 0 && sy < h) {
    c.beginPath();
    c.arc(sx, sy, 5, 0, Math.PI * 2);
    c.fillStyle = '#ffce68';
    c.fill();
    c.lineWidth = 2;
    c.strokeStyle = '#17191d';
    c.stroke();
  }
  if (marks) {
    const frame = ([x, z]: Pair, [u, v]: Pair, color: string) => {
      const left = px(Math.min(x, u)),
        top = py(Math.min(z, v));
      const width = (Math.abs(x - u) + 1) * scale,
        height = (Math.abs(z - v) + 1) * scale;
      c.fillStyle = color + '26';
      c.strokeStyle = color;
      c.lineWidth = 1.5;
      c.fillRect(left, top, width, height);
      c.strokeRect(left, top, width, height);
    };
    for (const [i, [a, b]] of [marks.bounds, ...marks.subtract].entries()) {
      frame([a[0], a[2]], [b[0], b[2]], i ? '#ff887d' : '#44c7ff');
    }
    if (rubber) frame(...rubber, '#ffe68c');
  }
  // Leave the selected column visible under the reticle.
  c.beginPath();
  c.arc(w / 2, h / 2, 9, 0, Math.PI * 2);
  c.strokeStyle = '#111820';
  c.lineWidth = 4;
  c.stroke();
  c.strokeStyle = '#fff';
  c.lineWidth = 1.5;
  c.stroke();
}
