import { legacyPlaceholder } from '../../../../packages/client/src/world-browser/java-legacy';
import { mapPixels } from '../../../../packages/client/src/world-browser/map-pixels';
import type { FineTile } from '../../../../packages/client/src/world-browser/world-profile';
import type { WorldLayers } from '../../../../packages/client/src/world-browser/world-layers';
import type { Marker } from '../../../../packages/client/src/world-browser/preflight';
import type { ExtractionBox } from '../../../../packages/client/src/world-browser/extraction';
import type {
  SurfaceAtlas,
  Sheet,
} from '../../../../packages/client/src/world-browser/surface-atlas';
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

export function worldBlockLabel(id: string) {
  const match = legacyPlaceholder.exec(id);
  return match ? `旧版未知方块 · ID ${match[1]} · 数据值 ${match[2]} · 仅供观察` : id;
}

export function readPoint(
  [x, z]: Pair,
  tiles: ReadonlyMap<string, MapTile>,
  regions: ReadonlySet<string>,
  atlas?: SurfaceAtlas,
) {
  const { chunkX, chunkZ, regionX, regionZ } = locateWorldCoord(x, z);
  const tile = tiles.get(chunkKey(chunkX, chunkZ));
  const offset = x - chunkX * 16 + 16 * (z - chunkZ * 16);
  const known = atlas?.sheets.get(chunkKey(regionX, regionZ))?.status[
    (chunkX & 31) + 32 * (chunkZ & 31)
  ];
  const hd =
    known === 3 || known === 4 || (tile && tile.status !== 'loaded' && tile.status !== 'evicted')
      ? undefined
      : atlas?.layers?.tile(chunkX, chunkZ);
  const top = hd?.top[offset] ?? tile?.top?.[offset];
  const color = tile?.colors?.[offset];
  let label: string;
  if (
    hd &&
    (!tile ||
      tile.status === 'evicted' ||
      top !== tile.top?.[offset] ||
      atlas?.layers?.edited(chunkX, chunkZ))
  )
    return {
      label:
        (top === air ? '空白' : 'Y ' + top) +
        ' · 高清地表' +
        (atlas?.layers?.edited(chunkX, chunkZ) ? ' · 已修改' : ''),
      chunkX,
      chunkZ,
      regionX,
      regionZ,
      diagnostic: tile?.diagnostic,
    };
  if (!tile) {
    const key = chunkKey(regionX, regionZ);
    const status = atlas?.sheets.get(key)?.status[(chunkX & 31) + 32 * (chunkZ & 31)];
    label =
      status === undefined
        ? regions.has(key)
          ? '尚未读'
          : '未索引'
        : [
            legend.ungenerated[0],
            legend.unread[0],
            '地表概览 · 双击精查',
            legend.corrupted[0],
            legend.unsupported[0],
            '仅可浏览 · 方块实体冲突',
          ][status]!;
  } else if (tile.status === 'evicted') label = '已回收 · 待读取';
  else if (tile.status !== 'loaded') label = legend[tile.status][0];
  else if (top === air) label = '空白';
  else if (top === undefined || !Number.isFinite(top)) label = '尚未读';
  else label = 'Y ' + top + (color?.toLowerCase() === legend.water[1] ? ' · 水面' : '');
  const id = tile?.blocks?.[offset];
  if (id && top !== air) label += ' · ' + worldBlockLabel(id);
  return { label, chunkX, chunkZ, regionX, regionZ, diagnostic: tile?.diagnostic };
}

// Tiles are immutable snapshots. Dropping the host's tile also releases its raster.
const pixels = new WeakMap<MapTile, HTMLCanvasElement>();
const hdRasters = new WeakMap<
  WorldLayers,
  { images: Map<Uint32Array, HTMLCanvasElement>; bytes: number }
>();
function hdRaster(layers: WorldLayers, tile: FineTile, scale: number) {
  const rgb = layers.fine(tile);
  const size = tile.textures ? (scale >= 8 ? 8 : scale >= 3 ? 4 : 1) : 1;
  let memory = hdRasters.get(layers);
  if (!memory) hdRasters.set(layers, (memory = { images: new Map(), bytes: 0 }));
  const cache = memory.images;
  const old = cache.get(rgb);
  if (old) {
    cache.delete(rgb);
    if (old.width === 16 * size) {
      cache.set(rgb, old);
      return old;
    }
    memory.bytes -= 4 * old.width ** 2;
    old.width = 0;
  }
  // Retain at most 12 MiB of 2D canvas pixels per live source. Separate from
  // the 3D geometry budget. Resizing an evicted canvas releases its backing.
  const cost = 4 * (size * 16) ** 2;
  while (memory.bytes + cost > 12 * 1024 * 1024 || cache.size >= 3072) {
    const [key, image] = cache.entries().next().value!;
    memory.bytes -= 4 * image.width ** 2;
    image.width = 0;
    cache.delete(key);
  }
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 16 * size;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(canvas.width, canvas.height);
  image.data.set(mapPixels(tile, rgb, size));
  ctx.putImageData(image, 0, 0);
  cache.set(rgb, canvas);
  memory.bytes += cost;
  return canvas;
}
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

const images = new WeakMap<Uint8ClampedArray, { revision: string; canvas: HTMLCanvasElement }>();
function sheetImage(sheet: Sheet, atlas: SurfaceAtlas) {
  const data = sheet.detail ?? sheet.colors;
  const old = images.get(data);
  const [rx, rz] = [sheet.origin[0] / 512, sheet.origin[1] / 512];
  const lit = atlas.layers?.shadows;
  const neighbors = lit
    ? [
        sheet,
        atlas.sheets.get(chunkKey(rx - 1, rz)),
        atlas.sheets.get(chunkKey(rx, rz - 1)),
        atlas.sheets.get(chunkKey(rx - 1, rz - 1)),
      ]
    : [sheet];
  const revision = neighbors.map((n) => n?.revision).join('/');
  if (old?.revision === revision) return old.canvas;
  const canvas = old?.canvas ?? document.createElement('canvas');
  const size = sheet.detail ? 128 : 32;
  if (canvas.width !== size) canvas.width = canvas.height = size;
  const c = canvas.getContext('2d')!;
  const image = c.createImageData(size, size);
  image.data.set(data);
  const unit = size / 32;
  if (lit) {
    const height = (x: number, z: number, otherwise: number) => {
      const y = neighbors[Number(x < 0) + 2 * Number(z < 0)]?.tops[(x & 31) + 32 * (z & 31)];
      return y === undefined || y === air ? otherwise : y;
    };
    for (let i = 0; i < 1024; i++) {
      const top = sheet.tops[i]!;
      if (top === air) continue;
      const x = i & 31,
        z = i >> 5;
      const grade = (top * 2 - height(x - 1, z, top) - height(x, z - 1, top)) * 0.013;
      const light =
        (1 + Math.max(-0.14, Math.min(0.12, grade))) *
        (height(x - 1, z - 1, top) > top + 12 ? 0.84 : 1);
      if (light === 1) continue;
      for (let v = 0; v < unit; v++)
        for (let u = 0; u < unit; u++) {
          const p = ((z * unit + v) * size + x * unit + u) * 4;
          for (let k = p; k < p + 3; k++) image.data[k] = image.data[k]! * light;
        }
    }
  }
  c.putImageData(image, 0, 0);
  for (let i = 0; i < 1024; i++) {
    const status = sheet.status[i];
    if (status === 1 || status === 2) continue;
    if (status === 5) {
      c.fillStyle = '#f4b756';
      c.fillRect((i % 32) * unit, (i >> 5) * unit, 1, 1);
      continue;
    }
    c.fillStyle =
      status === 0
        ? legend.ungenerated[1]
        : status === 4
          ? legend.unsupported[1]
          : legend.corrupted[1];
    c.fillRect((i % 32) * unit, (i >> 5) * unit, unit, unit);
  }
  images.set(data, { canvas, revision });
  return canvas;
}
function* visibleRegions(
  regions: ReadonlySet<string>,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
): Generator<Pair> {
  const a = Math.floor(x0 / 512),
    b = Math.floor(z0 / 512),
    u = Math.floor(x1 / 512),
    v = Math.floor(z1 / 512);
  if ((u - a + 1) * (v - b + 1) > regions.size) {
    for (const key of regions) {
      const [x, z] = key.split(',').map(Number) as [number, number];
      if (x >= a && x <= u && z >= b && z <= v) yield [x, z];
    }
  } else
    for (let z = b; z <= v; z++)
      for (let x = a; x <= u; x++) if (regions.has(chunkKey(x, z))) yield [x, z];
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
  atlas?: SurfaceAtlas,
  heat = true,
  blocked?: readonly Marker[],
  highlighted?: ExtractionBox,
  bookmarks?: readonly { worldX: number; worldZ: number }[],
) {
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  if (!w || !h) return;
  const start = performance.now();
  const layers = atlas?.layers;
  layers?.mapView(center, scale, w, h);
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
  for (const [rx, rz] of visibleRegions(regions, x0, z0, endX, endZ)) {
    const x = px(rx * 512),
      y = py(rz * 512),
      edge = Math.max(1, 512 * scale);
    c.fillStyle = legend.unread[1];
    c.fillRect(x, y, edge, edge);
    const sheet = atlas?.sheets.get(chunkKey(rx, rz));
    if (sheet && atlas) c.drawImage(sheetImage(sheet, atlas), x, y, edge, edge);
    if (edge >= 16 && layers?.grid !== false) {
      c.strokeStyle = '#637486';
      c.strokeRect(x, y, edge, edge);
    }
    if (edge >= 112 && layers?.labels !== false) {
      c.fillStyle = '#b4bfce';
      c.font = '11px Consolas, monospace';
      c.fillText('R ' + rx + ', ' + rz, x + 6, y + 15);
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
  if (layers) {
    for (const tile of layers.visible()) {
      if (scale < 0.35 && !layers.edited(tile.x, tile.z)) continue;
      const x = px(tile.x * 16),
        y = py(tile.z * 16);
      if (x + edge <= 0 || x >= w || y + edge <= 0 || y >= h) continue;
      const status = atlas?.sheets.get(chunkKey(tile.x >> 5, tile.z >> 5))?.status[
        (tile.x & 31) + 32 * (tile.z & 31)
      ];
      if (status === 3 || status === 4) continue;
      c.drawImage(hdRaster(layers, tile, scale), x, y, edge, edge);
      if (status === 5) {
        c.fillStyle = '#f4b756';
        c.fillRect(x, y, Math.min(5, edge), Math.min(5, edge));
      }
    }
    if (layers.labels)
      for (const [cx, cz] of layers.edits()) {
        const x = px(cx * 16),
          y = py(cz * 16);
        if (x + edge <= 0 || x >= w || y + edge <= 0 || y >= h) continue;
        c.strokeStyle = '#48dbaf';
        c.strokeRect(x, y, Math.max(edge, 2), Math.max(edge, 2));
      }
  }
  if (layers?.grid !== false) {
    const step =
      scale >= 2 ? 16 : scale >= 0.25 ? 128 : Math.max(512, 2 ** Math.ceil(Math.log2(28 / scale)));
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
  }
  const sx = px(spawn[0] + 0.5),
    sy = py(spawn[1] + 0.5);
  if (layers?.labels !== false && sx >= 0 && sx < w && sy >= 0 && sy < h) {
    c.beginPath();
    c.arc(sx, sy, 5, 0, Math.PI * 2);
    c.fillStyle = '#ffce68';
    c.fill();
    c.lineWidth = 2;
    c.strokeStyle = '#17191d';
    c.stroke();
  }
  if (layers?.labels !== false && bookmarks && !marks)
    for (const point of bookmarks) {
      const x = px(point.worldX + 0.5),
        y = py(point.worldZ + 0.5);
      if (x < 0 || x > w || y < 0 || y > h) continue;
      c.beginPath();
      c.moveTo(x, y - 7);
      c.lineTo(x + 6, y);
      c.lineTo(x, y + 7);
      c.lineTo(x - 6, y);
      c.closePath();
      c.fillStyle = '#6ce5d7';
      c.fill();
      c.lineWidth = 2;
      c.strokeStyle = '#132331';
      c.stroke();
    }
  if (heat && atlas && !marks) {
    for (const p of atlas.hotspots()) {
      const x = px(p.x + 0.5),
        y = py(p.z + 0.5);
      if (x < 0 || y < 0 || x > w || y > h) continue;
      c.beginPath();
      c.arc(x, y, Math.min(22, 5 + Math.sqrt(p.chunks) * 2), 0, Math.PI * 2);
      c.fillStyle = '#ff976834';
      c.fill();
      c.strokeStyle = '#201b16';
      c.lineWidth = 3;
      c.stroke();
      c.strokeStyle = '#ffa565';
      c.lineWidth = 1.5;
      c.stroke();
    }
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
    if (highlighted) {
      const [a, b] = highlighted;
      frame([a[0], a[2]], [b[0], b[2]], '#84e8a3');
    }
    if (blocked) {
      c.fillStyle = '#ff5b55';
      const size = Math.max(3, scale);
      for (const {
        at: [x, , z],
      } of blocked)
        c.fillRect(px(x + 0.5) - size / 2, py(z + 0.5) - size / 2, size, size);
    }
    if (rubber) frame(...rubber, '#ffe68c');
  }
  // Leave the selected column visible under the reticle.
  if (layers?.labels !== false || marks) {
    c.beginPath();
    c.arc(w / 2, h / 2, 9, 0, Math.PI * 2);
    c.strokeStyle = '#111820';
    c.lineWidth = 4;
    c.stroke();
    c.strokeStyle = '#fff';
    c.lineWidth = 1.5;
    c.stroke();
  }
  if (atlas?.metrics?.painted(start)) queueMicrotask(() => atlas.firstPaint?.());
}
