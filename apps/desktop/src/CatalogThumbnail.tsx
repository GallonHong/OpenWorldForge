import { useEffect, useId, useRef, useState } from 'react';
import type { PackSource, StateKey } from '@owf/client';
import {
  blockColor,
  catalogThumbnail,
  thumbnailFaces,
  cubeThumbnailFaces,
  cubeSides,
} from '@owf/viewport';

type Props = { record: StateKey; packs: readonly PackSource[]; size?: number; cube?: boolean };
type Tile = Awaited<ReturnType<typeof catalogThumbnail>>;
type CubeTiles = Partial<Record<(typeof cubeSides)[number], Tile>>;
const labels = { 3: '顶面', 5: '南面', 1: '东面' };
// Approximate the viewport's biome colours in SVG's sRGB space.
const tintRgb = {
  grass: [0.6, 0.81, 0.4],
  foliage: [0.46, 0.71, 0.3],
  water: [0.29, 0.57, 0.95],
} as const;

type ImageResult = {
  key: string;
  packs: readonly PackSource[];
  image?: Tile;
  tiles?: CubeTiles;
};

export function CatalogThumbnail({ record, packs, size = 36, cube = false }: Props) {
  const ref = useRef<SVGSVGElement>(null);
  const pattern = useId();
  const key = JSON.stringify([record.id, record.properties, cube]);
  const [visible, setVisible] = useState(false);
  const [result, setResult] = useState<ImageResult>();
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible || !packs.length) return;
    let active = true;
    async function load() {
      if (cube) {
        const tiles: CubeTiles = {};
        await Promise.all(
          cubeSides.map(async (side) => {
            tiles[side] = await catalogThumbnail(packs, record, side).catch(() => undefined);
          }),
        );
        if (active) setResult({ key, packs, tiles });
      } else {
        const image = await catalogThumbnail(packs, record).catch(() => undefined);
        if (active) setResult({ key, packs, image });
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [visible, key, packs]);
  const current = result?.key === key && result.packs === packs ? result : undefined;
  const image = current?.image;
  const color = '#' + blockColor(record.id).toString(16).padStart(6, '0');
  if (cube) {
    const tiles = current?.tiles;
    const description = cubeSides
      .map((side) => `${labels[side]} ${tiles?.[side]?.source ?? '缺少贴图，显示示意色'}`)
      .join(' · ');
    return (
      <svg
        ref={ref}
        width={size}
        height={size}
        style={{ width: size, height: size, flexShrink: 0, imageRendering: 'pixelated' }}
        viewBox="0 0 64 64"
        aria-hidden="true"
      >
        <title>{description}</title>
        {cubeThumbnailFaces(record).map(({ side, shade, points, transform }, i) => {
          const tile = tiles?.[side];
          const clip = `${pattern}-clip-${i}`;
          const filter = `${pattern}-tint-${i}`;
          const tint = tile?.tint ? tintRgb[tile.tint] : undefined;
          return (
            <g key={i}>
              {points && (
                <defs>
                  <clipPath id={clip}>
                    <polygon points={points} />
                  </clipPath>
                </defs>
              )}
              <g clipPath={points ? `url(#${clip})` : undefined}>
                <g transform={transform}>
                  {tint && (
                    <defs>
                      <filter id={filter} colorInterpolationFilters="sRGB">
                        <feComponentTransfer>
                          <feFuncR type="linear" slope={tint[0] * (1 - shade)} />
                          <feFuncG type="linear" slope={tint[1] * (1 - shade)} />
                          <feFuncB type="linear" slope={tint[2] * (1 - shade)} />
                        </feComponentTransfer>
                      </filter>
                    </defs>
                  )}
                  {tile ? (
                    <image
                      href={tile.src}
                      width="64"
                      height="64"
                      transform={`rotate(${90 * tile.turns} 32 32)`}
                      filter={
                        tint ? `url(#${filter})` : shade ? `brightness(${1 - shade})` : undefined
                      }
                    />
                  ) : (
                    <>
                      <rect width="64" height="64" fill={color} />
                      {shade > 0 && (
                        <rect width="64" height="64" fill="black" fillOpacity={shade} />
                      )}
                    </>
                  )}
                </g>
              </g>
            </g>
          );
        })}
      </svg>
    );
  }
  const faces = thumbnailFaces(record);
  const fill = image ? 'url(#' + pattern + ')' : color;
  return (
    <svg
      ref={ref}
      width={size}
      height={size}
      style={{ width: size, height: size, flexShrink: 0, imageRendering: 'pixelated' }}
      viewBox="0 0 64 64"
      aria-hidden="true"
    >
      <title>{image?.source ?? '缺少贴图，显示示意色'}</title>
      {image && (
        <defs>
          <pattern
            id={pattern}
            patternUnits="userSpaceOnUse"
            width="64"
            height="64"
            patternTransform={`rotate(${90 * image.turns} 32 32)`}
          >
            <image width="64" height="64" href={image.src} />
          </pattern>
        </defs>
      )}
      {faces.length ? (
        faces.map(({ points, shade }, i) => (
          <g key={i}>
            <polygon points={points} fill={fill} />
            <polygon points={points} fill="black" fillOpacity={shade} />
          </g>
        ))
      ) : (
        <rect width="64" height="64" rx="5" fill={fill} />
      )}
      {!image && (
        <g>
          <rect x="8" y="35" width="48" height="26" rx="4" fill="#10151bdd" />
          <text x="32" y="55" textAnchor="middle" fontSize="20" fill="white">
            缺图
          </text>
        </g>
      )}
    </svg>
  );
}
