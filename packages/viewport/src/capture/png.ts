import {
  captureSnapshot,
  elevations,
  renderCapture,
  type CaptureBlock,
  type CaptureFrame,
  type CaptureView,
  type FrameOptions,
} from './frame';

export type CaptureLayer = 'color' | 'depth' | 'id' | 'white';

export function paintCapture(
  canvas: HTMLCanvasElement,
  frame: CaptureFrame,
  layer: CaptureLayer = 'color',
  colorizeIds = false,
) {
  const { size } = frame.camera;
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) throw Error('无法创建摄影棚画布');
  const image = context.createImageData(size, size);
  const pixels = image.data;
  if (layer === 'color') pixels.set(frame.rgba);
  else {
    let max = 1;
    for (const d of frame.depth) if (Number.isFinite(d)) max = Math.max(max, d);
    for (let i = 0; i < frame.ids.length; i++) {
      const id = frame.ids[i]!;
      if (!id) continue;
      const k = i * 4;
      if (layer === 'id') {
        // RGB is an exact big-endian 24-bit index. Zero has no evidence.
        if (id > 0xffffff) throw Error('方块数超过编号图上限');
        const value = colorizeIds ? Math.imul(id, 0x9e3779) & 0xffffff : id;
        pixels[k] = value >>> 16;
        pixels[k + 1] = (value >>> 8) & 255;
        pixels[k + 2] = value & 255;
      } else {
        const depth = frame.depth[i]! / max;
        const shade = layer === 'white' ? 245 - 50 * depth : 255 - 210 * depth;
        pixels[k] = pixels[k + 1] = pixels[k + 2] = shade;
      }
      pixels[k + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
}

export async function capturePng(frame: CaptureFrame, layer: CaptureLayer = 'color') {
  const canvas = document.createElement('canvas');
  try {
    paintCapture(canvas, frame, layer);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(Error('无法编码摄影棚 PNG'));
      }, 'image/png'),
    );
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export type CaptureOptions = Pick<FrameOptions, 'slice'> & { signal?: AbortSignal };

export async function captureBuilding(
  blocks: readonly CaptureBlock[],
  name: string,
  options: CaptureOptions = {},
) {
  options.signal?.throwIfAborted();
  return exportElevations(captureSnapshot(blocks), name, options);
}

export async function exportElevations(
  source: ReturnType<typeof captureSnapshot>,
  name: string,
  options: CaptureOptions = {},
) {
  const { signal } = options;
  const slice = options.slice && { ...options.slice };
  const runId = crypto.randomUUID();
  const images: { view: CaptureView; filename: string; blob: Blob }[] = [];
  const views: {
    view: CaptureView;
    filename: string;
    camera: CaptureFrame['camera'];
    visibleBlocks: number;
  }[] = [];
  let included = 0;
  // Encode serially so a batch need not hold four depth and ID maps per building.
  for (const view of elevations) {
    signal?.throwIfAborted();
    const frame = renderCapture(source, view, { slice });
    included = frame.included;
    const visible = new Set<number>();
    for (const id of frame.ids) if (id) visible.add(id);
    const filename = view + '-' + runId + '.png';
    const blob = await capturePng(frame);
    signal?.throwIfAborted();
    images.push({ view, filename, blob });
    views.push({ view, filename, camera: frame.camera, visibleBlocks: visible.size });
  }
  const manifest = {
    version: 1,
    runId,
    name,
    revision: source.revision,
    blockCount: source.cells.length,
    includedBlocks: included,
    materials: source.materials,
    bounds: { min: source.min, max: source.max },
    size: source.size,
    front: '+Z',
    frontConfirmed: false,
    transform: 'identity',
    appearance: '示意色与简化方块模型，未加载资源包。正面沿 +Z，未经朝向确认。',
    visibility:
      '仅记录像素中心最近的面，包括玻璃。未命中或遮挡处未知。方向以 ±1、±2、±3 表示 ±X、±Y、±Z，依次为屏幕向右、向下、朝向相机。',
    views,
  };
  return { images, manifest };
}
