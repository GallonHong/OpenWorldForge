import { invoke } from '@tauri-apps/api/core';
import { parsePreview, type EditStatus, type WorldProjectStatus, type XYZ } from '../voxels';
import { openWorldSource } from './source';
import { comparisonDigest, type BrowserView, type DesktopWorld } from './desktop';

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
  compared: [number, number, string][];
};

/** A Java map's fast identity deliberately avoids hashing every region.
 * Re-authenticate saved original sections before attaching a new set of Files. */
export async function verifyBackups(
  session: DesktopWorld,
  source: WorldProjectStatus['source'],
  old: EditStatus,
  signal: AbortSignal,
  describe: (message: string) => void,
) {
  const previous = old.worldProject;
  if (!previous || previous.source.sourceId !== source.sourceId || old.pending)
    throw Error('本次关联与当前工程不符');
  for (const [i, center] of previous.backups.entries()) {
    signal.throwIfAborted();
    describe(
      `正在核对原始备份 ${i + 1} / ${previous.backups.length} · 区块 ${center.join(', ')}${source.bedrock ? '' : ' · 未备份的远处未逐格核对'}`,
    );
    const view = await session.jump(center[0] * 16 + 8, center[1] * 16 + 8, false, signal);
    signal.throwIfAborted();
    await invoke('verify_world_backup', {
      probe: { token: old.token, source, center, windowKey: session.editorKey(view) },
    });
    signal.throwIfAborted();
  }
}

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
  const compared: ComparedWorld['compared'] = [];
  try {
    for (const [i, center] of centers.entries()) {
      signal.throwIfAborted();
      describe(
        '正在核对 ' + (i + 1) + ' / ' + centers.length + ' 处修改 · 区块 ' + center.join(', '),
      );
      const x = center[0] * 16 + 8,
        z = center[1] * 16 + 8;
      const view = await session.jump(
        x,
        z,
        false,
        signal,
        undefined,
        false,
        source.bedrock ? undefined : (digest) => compared.push([x, z, digest]),
      );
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
        return { review, session, view, token: old.token, windowKey, compared };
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
  const fresh = await openWorldSource(
    job.session.sourceFiles,
    signal,
    () => {},
    async () => {},
  );
  if (fresh.descriptor.sourceId !== job.session.source.descriptor.sourceId)
    throw Error('复核期间存档发生变化，请重新选择新版存档');
  if (fresh.descriptor.platform === 'java' && !job.compared.length)
    throw Error('缺少同步窗口的原始记录摘要，请重新比对');
  for (const [x, z, expected] of job.compared) {
    signal.throwIfAborted();
    if ((await comparisonDigest(await fresh.readWindow(x, z, signal))) !== expected)
      throw Error(
        `复核期间区块 ${Math.floor(x / 16)}, ${Math.floor(z / 16)} 周边发生变化，请重新比对`,
      );
  }
  signal.throwIfAborted();
  return parsePreview(
    await invoke('apply_world_version', { token: job.token, windowKey: job.windowKey, decisions }),
  );
}
