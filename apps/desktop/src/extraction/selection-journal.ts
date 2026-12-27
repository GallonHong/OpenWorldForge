import type { XYZ } from '@owf/client';
import { brushState, type Snapshot } from '../../../../packages/client/src/extraction';
import {
  loadCheckpoint,
  replaceCheckpoints,
} from '../../../../packages/client/src/extraction/checkpoint';
import { selectionSize } from '../../../../packages/client/src/world-browser/extraction';
import { snapshotHash } from './SmartJob';
import { draftKey } from '../../../../packages/client/src/project-drafts';
import { type Frame, type Reader, inside, previewSelection, readFrame } from './selection-frame';

export type SelectionReceipt = { assetId: string; version: number; name: string };
// No source payloads, native proofs, camera or local paths in the journal.
export type Bookmark = Pick<Frame, 'draft' | 'bounds'> & {
  version: 2;
  batch: string;
  digest: string;
  confirmed: boolean;
  receipt?: SelectionReceipt;
};
// A reader may reuse the same Snapshot object after refreshing its cells.
// Hash the active content every time it is replayed or explicitly confirmed.
function content(src: Snapshot, columns?: ReadonlySet<number>) {
  const palette = src.palette.map(brushState);
  const states = Array<string | null>(src.cells.length + src.holes.length).fill(null);
  const area = src.size[0] * src.size[2];
  for (const [i, id] of src.cells)
    states[i] = !columns || columns.has(i % area) ? palette[id]! : '';

  return snapshotHash([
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
}
export async function bookmark(frame: Frame, batch: string): Promise<Bookmark> {
  const { draft, bounds, item } = frame;
  return {
    version: 2,
    draft,
    bounds,
    batch,
    confirmed: !item.reasons.length,
    digest: await snapshotHash([await content(frame.src), batch, draft, item.kind, item.cells]),
  };
}
// A brush may change distant terrain within the observation margin. This is
// only for one accepted in-session brush, never for opening a journal or
// replaying undo. Keep the full height of each selected/pinned column and
// its neighbours, including foundations. Holes and entity data stay strict.
export async function verifyBrushSelection(before: Frame, after: Frame) {
  const d = before.draft,
    { src } = before;
  const [w, , depth] = src.size;
  const guard = new Set<number>();
  const add = (x: number, z: number) => {
    for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++)
      for (let k = Math.max(0, z - 1); k <= Math.min(depth - 1, z + 1); k++) guard.add(i + k * w);
  };
  for (const i of before.item.cells) add(i % w, Math.floor(i / w) % depth);
  for (const p of [
    ...d.positive,
    ...d.negative,
    ...d.shared,
    ...d.include,
    ...d.exclude,
    ...(d.target ? [d.target.at] : []),
  ])
    add(p[0] - src.min[0], p[2] - src.min[2]);
  const changed =
    before.item.kind !== after.item.kind ||
    !!before.item.incomplete !== !!after.item.incomplete ||
    JSON.stringify(before.item.cells) !== JSON.stringify(after.item.cells) ||
    JSON.stringify(before.sharedReview ?? []) !== JSON.stringify(after.sharedReview ?? []) ||
    JSON.stringify(before.draft) !== JSON.stringify(after.draft) ||
    (await content(before.src, guard)) !== (await content(after.src, guard));
  if (changed) throw Error('地形已改变选区、手动标记或支撑，请重新核对选区');
}

export async function replay(mark: Bookmark, reader: Reader, signal: AbortSignal) {
  if (
    mark.version !== 2 ||
    !mark.draft ||
    typeof mark.digest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(mark.digest) ||
    Object.keys(mark).some(
      (k) => !['version', 'draft', 'bounds', 'batch', 'digest', 'confirmed', 'receipt'].includes(k),
    ) ||
    Object.keys(mark.draft).some(
      (k) =>
        !['include', 'exclude', 'negative', 'positive', 'shared', 'target', 'local'].includes(k),
    ) ||
    (mark.draft.local !== undefined && typeof mark.draft.local !== 'boolean') ||
    (mark.receipt !== undefined &&
      (!mark.confirmed ||
        !mark.receipt ||
        typeof mark.receipt.assetId !== 'string' ||
        !mark.receipt.assetId ||
        !Number.isSafeInteger(mark.receipt.version) ||
        mark.receipt.version < 1 ||
        typeof mark.receipt.name !== 'string')) ||
    typeof mark.batch !== 'string' ||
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
  const checked = await bookmark(frame, mark.batch);
  if (checked.digest !== mark.digest || checked.confirmed !== mark.confirmed)
    throw Error('来源或选区已变化，无法沿用旧结果，请重新选取');
  signal.throwIfAborted();
  return frame;
}
// A pristine file may get a different working-copy ID each time it opens.
// Only unchanged sessions are eligible for a secondary lookup. Revisions,
// previews, saved workspaces and explicit drafts use their own project IDs.
export function pristineOrigin(input: {
  selectionOrigin?: string;
  revision: number;
  edit?: { cursor?: number; pending?: number };
}) {
  return input.revision === 0 &&
    !input.edit?.cursor &&
    !input.edit?.pending &&
    input.selectionOrigin?.trim()
    ? input.selectionOrigin
    : undefined;
}

let queue = Promise.resolve();
let retry: (() => Promise<void>) | undefined;
const journalKey = async (key: string, origin = false) =>
  'editor-selection.v2.' + (origin ? 'origin.' : 'project.') + (await draftKey(key));
type Entry = { mark: Bookmark; check: string };
async function read(key: string) {
  const entry = (await loadCheckpoint(key)) as Entry | undefined;
  if (entry === undefined) return;
  if (
    !entry?.mark ||
    entry.mark.version !== 2 ||
    entry.check !== (await snapshotHash([key, entry.mark]))
  )
    throw Error('本机选区草稿版本或内容已变化，请重新选择');
  return entry.mark;
}
export async function recover(sourceKey: string, origin?: string) {
  await queue;
  const primary = await read(await journalKey(sourceKey));
  return primary ?? (origin ? read(await journalKey(origin, true)) : undefined);
}
export function persist(sourceKey: string, mark?: Bookmark, origin?: string) {
  const save = async () => {
    const ids = [await journalKey(sourceKey)];
    if (origin) ids.push(await journalKey(origin, true));
    const entries: [string, Entry | undefined][] = [];
    for (const id of ids)
      entries.push([id, mark ? { mark, check: await snapshotHash([id, mark]) } : undefined]);
    await replaceCheckpoints(entries);
  };
  const write = queue.then(save);
  queue = write.then(
    () => {
      retry = undefined;
    },
    () => {
      retry = save;
    },
  );
  return write;
}
export function flushSelectionJournal() {
  const flushed = queue.then(async () => {
    if (retry) {
      await retry();
      retry = undefined;
    }
  });
  queue = flushed.catch(() => {});
  return flushed;
}
