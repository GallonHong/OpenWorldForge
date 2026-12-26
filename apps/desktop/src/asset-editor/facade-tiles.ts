import { useContext, useEffect, useMemo, useState } from 'react';
import type { FaceIndex, PackSource } from '@owf/client';
import { catalogThumbnail } from '@owf/viewport';
import type { SceneBlock } from '../../../../packages/client/src/archivox/scene';
import { wallMaterials, type Face } from '../../../../packages/client/src/asset-editor/facade';
import { ArtworkPacks, materialState } from '../BlockArtwork';

const sides: Record<Face, FaceIndex> = { '+X': 1, '-X': 0, '+Z': 5, '-Z': 4, '+Y': 3 };
type Tile = { image: HTMLCanvasElement; source: string };
type Result = {
  keys: readonly string[];
  packs: readonly PackSource[];
  face: Face;
  images: Map<string, Tile>;
};
const empty = new Map<string, Tile>();

async function resolveTile(packs: readonly PackSource[], state: string, side: FaceIndex) {
  const texture = await catalogThumbnail(packs, materialState(state), side);
  if (!texture) return;
  const image = new Image();
  image.src = texture.src;
  await image.decode();
  const tile = document.createElement('canvas');
  tile.width = tile.height = 64;
  const ctx = tile.getContext('2d');
  if (!ctx) return;
  ctx.translate(32, 32);
  ctx.rotate((texture.turns * Math.PI) / 2);
  ctx.drawImage(image, -32, -32, 64, 64);
  if (texture.tint) {
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = texture.tint === 'water' ? '#397abe99' : '#609c3899';
    ctx.fillRect(-32, -32, 64, 64);
  }
  return { image: tile, source: texture.source };
}

// Resolve only the most common visible states. Source PNGs and models are cached by the
// same loader as the block catalogue. Never put a resource path in an asset annotation.
export function useFacadeTiles(blocks: SceneBlock[], offsets: Int32Array, face: Face) {
  const packs = useContext(ArtworkPacks);
  const [result, setResult] = useState<Result>();
  const keys = useMemo(() => {
    const counts = new Map<string, number>();
    for (const index of offsets) {
      const b = blocks[index];
      if (b) counts.set(b.state, (counts.get(b.state) ?? 0) + 1);
    }
    return [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)!).slice(0, 255);
  }, [blocks, offsets]);
  useEffect(() => {
    if (!packs.length) return;
    let active = true;
    const images = new Map<string, Tile>();
    const pending = [...new Set([...Object.keys(wallMaterials), ...keys])].slice(0, 256);
    async function load() {
      while (active && pending.length) {
        const state = pending.shift()!;
        const tile = await resolveTile(packs, state, sides[face]).catch(() => undefined);
        if (tile) images.set(state, tile);
      }
    }
    void Promise.all(Array.from({ length: 4 }, load)).then(() => {
      if (active) setResult({ packs, keys, face, images });
    });
    return () => {
      active = false;
    };
  }, [packs, keys, face]);
  const loaded = result?.packs === packs && result.keys === keys && result.face === face;
  return {
    tiles: loaded ? result.images : empty,
    loading: packs.length > 0 && !loaded,
    hasPacks: packs.length > 0,
  };
}
