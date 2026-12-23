import { decodeSchematic } from '../archivox';
import { decodeExtra } from '../archivox/extra';
import type { SceneBlock } from '../archivox/scene';
import type { AssetLibraryStore } from './store';
import type { LibraryFormat, LibraryPlatform, LibraryVersionRef } from './types';

const MAX_THUMB_BLOCKS = 4096;
const MAX_PREVIEW_SOURCE_BYTES = 4 * 1024 * 1024;

function colorForBlock(state: string): string {
  const id = state.split('[')[0] ?? state;
  if (id.includes('water')) return '#3b82f6';
  if (id.includes('glass')) return '#7dd3fc';
  if (id.includes('leaves') || id.includes('grass') || id.includes('moss')) return '#4d8b55';
  if (id.includes('oak') || id.includes('spruce') || id.includes('birch') || id.includes('plank'))
    return '#b48a5a';
  if (id.includes('log') || id.includes('wood')) return '#7c5a38';
  if (id.includes('sand') || id.includes('gold')) return '#d4b46a';
  if (id.includes('brick') && !id.includes('stone')) return '#a85544';
  if (id.includes('diamond')) return '#38bdf8';
  if (id.includes('iron') || id.includes('metal')) return '#cbd5e1';
  if (id.includes('chest') || id.includes('barrel')) return '#9a6b35';
  if (id.includes('sign')) return '#c29b68';
  if (id.includes('dirt')) return '#866043';
  if (id.includes('stone') || id.includes('cobble') || id.includes('slate')) return '#8a929e';
  if (id.includes('wool') || id.includes('carpet') || id.includes('red')) return '#c75b5b';
  // Deterministic muted fallback hash for modded/other blocks.
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  const hue = h % 360;
  return `hsl(${hue}, 32%, 52%)`;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function buildPlaceholderSvg(format: LibraryFormat, platform: LibraryPlatform): string {
  const accent = platform === 'bedrock' ? '#56b6c2' : '#e5a44d';
  const label = format.toUpperCase();
  const sub = platform === 'bedrock' ? 'BEDROCK' : 'JAVA';
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="96" viewBox="0 0 128 96">',
    '<rect width="128" height="96" rx="6" fill="#181c24"/>',
    '<g transform="translate(64,40)">',
    `<polygon points="0,-20 22,-8 0,4 -22,-8" fill="${accent}" fill-opacity="0.9"/>`,
    `<polygon points="-22,-8 0,4 0,24 -22,12" fill="${accent}" fill-opacity="0.58"/>`,
    `<polygon points="22,-8 0,4 0,24 22,12" fill="${accent}" fill-opacity="0.4"/>`,
    '</g>',
    `<text x="64" y="80" text-anchor="middle" font-family="ui-monospace,monospace" font-size="10" fill="#cbd5e1">${escapeXml(label)} · ${escapeXml(sub)}</text>`,
    '</svg>',
  ].join('');
}

function buildIsometricSvg(blocks: readonly SceneBlock[], format: LibraryFormat): string {
  const solid = blocks.filter((b) => {
    const id = b.state.split('[')[0];
    return id !== 'minecraft:air' && id !== 'minecraft:cave_air' && id !== 'minecraft:void_air';
  });
  if (!solid.length) {
    return buildPlaceholderSvg(format, format === 'mcstructure' ? 'bedrock' : 'java');
  }
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (const b of solid) {
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.z < minZ) minZ = b.z;
    if (b.x > maxX) maxX = b.x;
    if (b.y > maxY) maxY = b.y;
    if (b.z > maxZ) maxZ = b.z;
  }
  // Subsample deterministically if dense so SVG stays tiny and fast.
  const stride = Math.max(1, Math.ceil(solid.length / MAX_THUMB_BLOCKS));
  const picked: SceneBlock[] = [];
  for (let i = 0; i < solid.length; i += stride) picked.push(solid[i]!);
  // Painter's order: back-to-front by x + z, bottom-to-top by y.
  picked.sort((a, b) => a.x + a.z - (b.x + b.z) || a.y - b.y || a.x - b.x);

  const proj = (x: number, y: number, z: number): [number, number] => [
    (x - z) * 0.866,
    (x + z) * 0.5 - y,
  ];
  let pxMin = Infinity,
    pyMin = Infinity,
    pxMax = -Infinity,
    pyMax = -Infinity;
  for (const b of picked) {
    const [sx, sy] = proj(b.x - minX, b.y - minY, b.z - minZ);
    if (sx - 1 < pxMin) pxMin = sx - 1;
    if (sx + 1 > pxMax) pxMax = sx + 1;
    if (sy - 1.2 < pyMin) pyMin = sy - 1.2;
    if (sy + 1.2 > pyMax) pyMax = sy + 1.2;
  }
  const spanX = Math.max(2, pxMax - pxMin);
  const spanY = Math.max(2, pyMax - pyMin);
  const scale = Math.min(104 / spanX, 76 / spanY);
  const offX = 64 - ((pxMin + pxMax) / 2) * scale;
  const offY = 48 - ((pyMin + pyMax) / 2) * scale;

  const shapes: string[] = [];
  for (const b of picked) {
    const [rx, ry] = proj(b.x - minX, b.y - minY, b.z - minZ);
    const cx = (offX + rx * scale).toFixed(1);
    const cy = (offY + ry * scale).toFixed(1);
    const hw = (0.866 * scale).toFixed(1);
    const hh = (0.5 * scale).toFixed(1);
    const sh = scale.toFixed(1);
    const fill = colorForBlock(b.state);
    shapes.push(
      `<polygon points="${cx},${(Number(cy) - Number(hh)).toFixed(1)} ${(Number(cx) + Number(hw)).toFixed(1)},${cy} ${cx},${(Number(cy) + Number(hh)).toFixed(1)} ${(Number(cx) - Number(hw)).toFixed(1)},${cy}" fill="${fill}"/>`,
      `<path d="M${(Number(cx) - Number(hw)).toFixed(1)},${cy}v${sh}l${hw},${hh}v-${sh}z" fill="${fill}" opacity="0.76"/>`,
      `<path d="M${(Number(cx) + Number(hw)).toFixed(1)},${cy}v${sh}l-${hw},${hh}v-${sh}z" fill="${fill}" opacity="0.54"/>`,
    );
  }
  // Keep bounding box unused vars noted.
  void maxX;
  void maxY;
  void maxZ;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="96" viewBox="0 0 128 96">',
    '<rect width="128" height="96" rx="6" fill="#181c24"/>',
    ...shapes,
    '</svg>',
  ].join('');
}

export function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function refKey(ref: LibraryVersionRef): string {
  return `${ref.assetId}@${ref.version}`;
}

/**
 * On-demand, concurrency-bounded, discardable thumbnail queue.
 * Never touches Rust's 16-item placement cache or blocks placement when thumbnails fail.
 */
export class ThumbnailQueue {
  private readonly cache = new Map<string, string>();
  private readonly pending = new Map<string, Promise<string>>();
  private readonly waiting: (() => void)[] = [];
  private active = 0;

  constructor(
    private readonly store: AssetLibraryStore,
    private readonly maxConcurrent = 2,
    private readonly maxEntries = 64,
  ) {}

  get cachedCount(): number {
    return this.cache.size;
  }

  private remember(key: string, url: string) {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, url);
  }

  private async acquire(): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active++;
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiting.shift();
    if (next) next();
  }

  async load(ref: LibraryVersionRef): Promise<string> {
    const key = refKey(ref);
    const hit = this.cache.get(key);
    if (hit) {
      this.remember(key, hit);
      return hit;
    }
    const existing = this.pending.get(key);
    if (existing) return existing;

    const job = (async () => {
      await this.acquire();
      try {
        const stored = await this.store.getThumbnail(ref);
        if (stored) {
          const text = new TextDecoder().decode(stored.data);
          const url = stored.mimeType === 'image/svg+xml' ? svgToDataUrl(text) : '';
          if (url) {
            this.remember(key, url);
            return url;
          }
        }
        const detail = await this.store.getVersion(ref);
        let svg = buildPlaceholderSvg(detail.version.format, detail.version.platform);
        if (
          detail.version.platform === 'java' &&
          detail.version.bytes <= MAX_PREVIEW_SOURCE_BYTES
        ) {
          try {
            const raw = await this.store.getOriginalBytes(ref);
            const doc =
              detail.version.format === 'schem'
                ? await decodeSchematic(raw)
                : await decodeExtra(detail.version.format as 'nbt' | 'litematic', raw);
            svg = buildIsometricSvg(doc.blocks, detail.version.format);
          } catch {
            // Fall back cleanly to format placeholder without breaking library browsing.
          }
        }
        const encoded = new TextEncoder().encode(svg);
        try {
          await this.store.setThumbnail(ref, 'image/svg+xml', encoded);
        } catch {
          // Thumbnail cache write failure is non-fatal (quota/read-only).
        }
        const url = svgToDataUrl(svg);
        this.remember(key, url);
        return url;
      } finally {
        this.release();
        this.pending.delete(key);
      }
    })();

    this.pending.set(key, job);
    return job;
  }

  async clear(): Promise<void> {
    this.cache.clear();
    await this.store.clearThumbnails();
  }
}
