import { useContext, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { PackSource, VoxelPreview } from '@owf/client';
import type { createViewport } from '@owf/viewport';
import { ArtworkPacks } from '../BlockArtwork';

export function materialLabel(packs: readonly PackSource[], percent?: number) {
  if (!packs.length) return '未启用材质包 · 示意色';
  if (percent === undefined) return '正在读取本地材质';
  if (!percent) return '缺少材质 · 示意色';
  const source = packs.every((p) => 'version' in p && p.version) ? '原版材质' : '本地材质';
  return source + ' ' + percent + '%' + (percent < 100 ? ' · 缺图用示意色' : '');
}

// The owning scene mounts the canvas and loads geometry before this hook.
// Changing the pack stack should not reset the camera, cut plane or mask.
export function usePreviewMaterials(
  viewer: RefObject<ReturnType<typeof createViewport> | null>,
  world: VoxelPreview,
  error: string,
) {
  const packs = useContext(ArtworkPacks);
  const prior = useRef(packs);
  const [label, setLabel] = useState(() => materialLabel(packs));
  useLayoutEffect(() => {
    const view = viewer.current;
    if (!view || error) return;
    const abort = new AbortController();
    const { signal } = abort;
    setLabel(materialLabel(packs));
    const refresh = async () => {
      if (prior.current !== packs) {
        prior.current = packs;
        await view.applyPacks([], signal);
      }
      if (signal.aborted || !packs.length) return;
      const report = await view.applyPacks(packs, signal);
      if (!signal.aborted)
        setLabel(
          materialLabel(
            packs,
            report?.total ? Math.floor((report.matched * 100) / report.total) : 0,
          ),
        );
    };
    void refresh().catch(() => {
      if (!signal.aborted) setLabel('材质不可用 · 示意色');
    });
    return () => abort.abort();
  }, [viewer, world, packs, error]);
  return label;
}
