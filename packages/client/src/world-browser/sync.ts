import { invoke } from '@tauri-apps/api/core';
import { parsePreview, type EditStatus, type WorldProjectStatus, type XYZ } from '../voxels';
import { openWorldSource } from './source';
import type { BrowserView, DesktopWorld } from './desktop';

export type VersionConflict = {
  at: XYZ;
  before: string;
  edited: string;
  incoming: string;
  dependency?: XYZ;
  canKeep: boolean;
};
export type VersionChoice = { at: XYZ; keepEdit: boolean };
export type VersionReview = {
  copied: number;
  identical: number;
  canReplay: boolean;
  conflicts: VersionConflict[];
};
export type ComparedWorld = {
  review: VersionReview;
  session: DesktopWorld;
  view: BrowserView;
  token: number;
  windowKey: [number, number];
};

export async function compareVersions(
  session: DesktopWorld,
  source: WorldProjectStatus['source'],
  old: EditStatus,
  signal: AbortSignal,
  describe: (message: string) => void,
): Promise<ComparedWorld> {
  const previous = old.worldProject;
  if (!previous || old.pending) throw Error('请先打开工程并完成尚未应用的预览');
  const centers = previous.backups.length ? previous.backups : [previous.center];
  let browserId: number | undefined;
  try {
    for (const [i, center] of centers.entries()) {
      signal.throwIfAborted();
      describe(
        '正在核对 ' + (i + 1) + ' / ' + centers.length + ' 处修改 · 区块 ' + center.join(', '),
      );
      const view = await session.jump(center[0] * 16 + 8, center[1] * 16 + 8, false, signal);
      const windowKey = session.editorKey(view);
      browserId = windowKey[0];
      const review = await invoke<VersionReview | null>('compare_world_version', {
        probe: { token: old.token, center, windowKey, source: i === 0 ? source : undefined },
      });
      signal.throwIfAborted();
      if (review) {
        if (
          i + 1 !== centers.length ||
          !Array.isArray(review.conflicts) ||
          review.conflicts.length > 65536
        )
          throw Error('比对范围不一致，请重新读取');
        return { review, session, view, token: old.token, windowKey };
      }
    }
    throw Error('尚未读完需要对比的区域');
  } catch (e) {
    if (browserId !== undefined)
      await invoke('cancel_world_version', { token: old.token, browserId }).catch(() => {});
    throw e;
  }
}

export function cancelComparison({ windowKey, token }: ComparedWorld) {
  return invoke('cancel_world_version', { token, browserId: windowKey[0] });
}
export async function applyComparison(
  job: ComparedWorld,
  decisions: VersionChoice[],
  signal: AbortSignal,
) {
  if (decisions.length !== job.review.conflicts.length) throw Error('请先处理所有冲突');
  const fresh = await openWorldSource(job.session.sourceFiles, signal);
  if (fresh.descriptor.sourceId !== job.session.source.descriptor.sourceId)
    throw Error('复核期间存档发生变化，请重新选择新版存档');
  signal.throwIfAborted();
  return parsePreview(
    await invoke('apply_world_version', { token: job.token, windowKey: job.windowKey, decisions }),
  );
}
