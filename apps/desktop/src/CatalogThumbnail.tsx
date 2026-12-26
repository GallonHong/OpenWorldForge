import { useEffect, useId, useRef, useState } from 'react';
import type { PackSource, StateKey } from '@owf/client';
import { blockColor, catalogThumbnail, thumbnailFaces } from '@owf/viewport';

type Props = { record: StateKey; packs: readonly PackSource[]; size?: number };
type ImageResult = {
  key: string;
  packs: readonly PackSource[];
  image: Awaited<ReturnType<typeof catalogThumbnail>>;
};

export function CatalogThumbnail({ record, packs, size = 36 }: Props) {
  const ref = useRef<SVGSVGElement>(null);
  const pattern = useId();
  const key = JSON.stringify([record.id, record.properties]);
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
    catalogThumbnail(packs, record)
      .catch(() => undefined)
      .then((image) => {
        if (active) setResult({ key, packs, image });
      });
    return () => {
      active = false;
    };
  }, [visible, key, packs]);
  const image = result?.key === key && result.packs === packs ? result.image : undefined;
  const color = '#' + blockColor(record.id).toString(16).padStart(6, '0');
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
