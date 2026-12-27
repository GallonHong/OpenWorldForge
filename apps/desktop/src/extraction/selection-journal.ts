import type { XYZ } from '@owf/client';
import { brushState, type Snapshot } from '../../../../packages/client/src/extraction';
import {
  deleteCheckpoint,
  loadCheckpoint,
  saveCheckpoint,
} from '../../../../packages/client/src/extraction/checkpoint';
import { selectionSize } from '../../../../packages/client/src/world-browser/extraction';
import { snapshotHash } from './SmartJob';
import { draftKey } from '../../../../packages/client/src/project-drafts';
import { type Frame, type Reader, inside, previewSelection, readFrame } from './selection-frame';

export type SelectionReceipt = { assetId: string; version: number; name: string };
// No source payloads, native proofs, camera or local paths in the journal.
export type Bookmark = Pick<Frame, 'draft' | 'bounds'> & {
  version: 1;
  batch: string;
  digest: string;
  confirmed: boolean;
  receipt?: SelectionReceipt;
};
const digests = new WeakMap<Snapshot, Promise<string>>();
function content(src: Snapshot) {
  let digest = digests.get(src);
  if (!digest) {
    const palette = src.palette.map(brushState);
    const states = Array<string | null>(src.cells.length + src.holes.length).fill(null);
    for (const [i, id] of src.cells) states[i] = palette[id]!;
    digest = snapshotHash([
      src.source.platform,
      src.source.dimension,
      src.dataVersion,
      src.mode,
      src.geometry,
      src.min,
      src.size,
      states,
      src.restricted,
      src.stripped,
      src.entities,
      src.entityTypes,
      src.entityVersions,
      src.entityPairs,
    ]);
    digests.set(src, digest);
  }
  return digest;
}
export async function bookmark(frame: Frame, batch: string): Promise<Bookmark> {
  const { draft, bounds, item } = frame;
  return {
    version: 1,
    draft,
    bounds,
    batch,
    confirmed: !item.reasons.length,
    digest: await snapshotHash([await content(frame.src), item.kind, item.cells]),
  };
}
export async function replay(mark: Bookmark, reader: Reader, signal: AbortSignal) {
  if (
    mark.version !== 1 ||
    !mark.draft ||
    typeof mark.confirmed !== 'boolean' ||
    !/^[-a-z0-9]{1,80}$/i.test(mark.batch)
  )
    throw Error('选区草稿无效');
  selectionSize({ bounds: mark.bounds, subtract: [] });
  const { include, exclude, positive, negative, shared, target } = mark.draft;
  const valid = (p: XYZ) => Array.isArray(p) && p.length === 3 && inside(p, mark.bounds);
  if (
    [include, exclude, positive, negative, shared].some(
      (group) => !Array.isArray(group) || group.length > 65536 || !group.every(valid),
    ) ||
    include.length + exclude.length > 65536 ||
    positive.length + negative.length + shared.length > 64 ||
    (target && (!['building', 'object'].includes(target.kind) || !valid(target.at)))
  )
    throw Error('选区草稿坐标或数量异常');
  const src = await readFrame(reader, mark.bounds, signal);
  const frame = await previewSelection(src, mark.draft, signal, mark.confirmed);
  if ((await bookmark(frame, mark.batch)).digest !== mark.digest)
    throw Error('来源或选区已变化，无法沿用旧结果，请重新选取');
  signal.throwIfAborted();
  return frame;
}
let queue = Promise.resolve();
const journalKey = async (sourceKey: string) =>
  'editor-selection.v1.' + (await draftKey(sourceKey));
export async function recover(sourceKey: string) {
  await queue;
  return (await loadCheckpoint(await journalKey(sourceKey))) as Bookmark | undefined;
}
export function persist(sourceKey: string, mark?: Bookmark) {
  const write = queue.then(async () => {
    const id = await journalKey(sourceKey);
    return mark ? saveCheckpoint(id, mark) : deleteCheckpoint(id);
  });
  queue = write.catch(() => {});
  return write;
}
