import { useEffect, useMemo, useRef, useState } from 'react';
import type { AssetLibraryStore, EditStatus, XYZ } from '@owf/client';
import {
  selectionOwner,
  changedMembership,
  groupBounds,
  type GroupAction,
} from '../../../../packages/client/src/groups';
import type { SmartSelection } from '@owf/viewport';
import { pos } from '../../../../packages/client/src/extraction';
import {
  entityReport,
  saveRestriction,
} from '../../../../packages/client/src/extraction/entity-policy';
import type { ExtractionBox } from '../../../../packages/client/src/world-browser/extraction';
import { SmartJob, explain } from './SmartJob';
import { groups, marker } from './guide-tools';
import {
  boxSolids,
  editDraft,
  emptyDraft,
  inside,
  key,
  previewSelection,
  readFrame,
  readContext,
  selectBounds,
  selectedWorld,
  trackTarget,
  widen,
  type Frame,
  type Limits,
  type Reader,
  type SelectionMode,
} from './selection-frame';
import {
  bookmark,
  persist,
  pristineOrigin,
  recover,
  replay,
  verifyBrushSelection,
  type Bookmark,
  type SelectionReceipt,
} from './selection-journal';

type HistoryEvent = { label: string; undo: () => Promise<boolean>; redo: () => Promise<boolean> };
export type EditorSelectionInput = {
  sourceKey: string;
  selectionOrigin?: string;
  revision: number;
  edit?: Pick<EditStatus, 'groups' | 'cursor' | 'pending' | 'activeGroup'>;
  enabled: boolean;
  detailEnabled?: boolean;
  observe: Reader;
  prepareGroup?: (
    bounds: [XYZ, XYZ],
    signal: AbortSignal,
  ) => Promise<[number, number, number] | undefined>;
  limits?: Limits;
  finiteBlueprint?: boolean;
  library?: AssetLibraryStore;
  onSaved?: (receipt: SelectionReceipt) => void;
  onViewAsset?: (receipt: SelectionReceipt) => void;
  onLocate?: (at: XYZ) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onHistory?: (event: HistoryEvent) => void;
};
type Live = { frame: Frame; mark: Bookmark; revision: number };
type Step = { before?: Bookmark; after?: Bookmark; membership?: number };
const hint = '点墙面或屋顶选建筑，也可直接单选、框选或打点';
const busyHint = '正在处理上一笔，可取消后重新选择';

export function useEditorSelection(options: EditorSelectionInput) {
  const opts = useRef(options);
  opts.current = options;
  const [mode, changeMode] = useState<SelectionMode>('building');
  const [action, setAction] = useState<'replace' | 'add' | 'subtract'>('add');
  const [firstCorner, corner] = useState<XYZ>();
  const [wallOnly, showWall] = useState(false);
  const [retry, setRetry] = useState<'read' | 'budget'>();
  const [failedPoint, failAt] = useState<XYZ>();
  function setMode(next: SelectionMode) {
    if (next !== mode) corner(undefined);
    if (next === 'building' || next === 'object') setAction('add');
    changeMode(next);
  }
  const [notice, say] = useState(hint);
  const [progress, showProgress] = useState('');
  const [live, publish] = useState<Live>();
  const present = useRef<Live | undefined>(undefined);
  const history = useRef<{ past: Step[]; future: Step[] }>({ past: [], future: [] });
  const operation = useRef<AbortController | undefined>(undefined);
  const previous = useRef(options.edit);
  // A world edit still consumes just the native cursor step. These are
  // selection bookmarks for that step, not extra undo commands or voxels.
  const linked = useRef(new Map<number, Step>());
  const brushes = useRef(new Map<number, { before: Bookmark; after?: Bookmark }>());
  function recordedWorldStep(step: number, isBrush: boolean) {
    // A freshly committed edit can occupy the cursor of a discarded redo.
    for (const cursor of brushes.current.keys()) if (cursor >= step) brushes.current.delete(cursor);
    const base = present.current;
    if (!isBrush || !base || base.revision !== opts.current.revision) return;
    brushes.current.set(step, { before: base.mark });
    if (brushes.current.size > 128) brushes.current.delete(brushes.current.keys().next().value!);
  }
  const queued = useRef<{ cursor: number; batch: string; membership?: number } | undefined>(
    undefined,
  );
  const busy = !!progress;
  function cancel() {
    operation.current?.abort();
    operation.current = undefined;
    showProgress('');
    say('已取消，保留此前选区');
  }
  async function run(title: string, fn: (signal: AbortSignal) => Promise<void>) {
    if (operation.current) {
      say(busyHint);
      return false;
    }
    const controller = new AbortController(),
      { signal } = controller;
    operation.current = controller;
    showProgress(title);
    try {
      await fn(signal);
      signal.throwIfAborted();
      return true;
    } catch (e) {
      if (!signal.aborted) say(explain(e));
      return false;
    } finally {
      if (operation.current === controller) {
        operation.current = undefined;
        showProgress('');
      }
    }
  }
  function update(next: Live | undefined, message: string, save = true) {
    present.current = next;
    showWall(false);
    corner(undefined);
    failAt(undefined);
    setRetry(undefined);
    publish(next);
    say(message);
    const sourceKey = opts.current.sourceKey;
    if (save && sourceKey)
      void persist(sourceKey, next?.mark, pristineOrigin(opts.current)).catch((e) => {
        if (present.current === next && sourceKey === opts.current.sourceKey)
          say('当前结果仍在内存，草稿保存失败 · ' + explain(e));
      });
  }
  useEffect(() => {
    present.current = undefined;
    linked.current.clear();
    brushes.current.clear();
    previous.current = options.edit;
    queued.current = undefined;
    showWall(false);
    corner(undefined);
    failAt(undefined);
    setRetry(undefined);
    setAction('add');
    publish(undefined);
    history.current = { past: [], future: [] };
    say(hint);
    const sourceKey = options.sourceKey;
    if (sourceKey)
      void run('检查选区草稿', async (signal) => {
        const origin = pristineOrigin(options);
        const mark = await recover(sourceKey, origin);
        signal.throwIfAborted();
        if (!mark) return;
        if (mark.draft.local && !opts.current.finiteBlueprint)
          throw Error('局部素材草稿不能用于世界窗口');
        const frame = await replay(mark, opts.current.observe, signal);
        signal.throwIfAborted();
        update({ frame, mark, revision: opts.current.revision }, '已复核并恢复本机选区草稿', false);
        if (origin) await persist(sourceKey, mark);
      });
    return () => {
      operation.current?.abort();
      operation.current = undefined;
    };
  }, [options.sourceKey]);
  useEffect(
    () => () => {
      operation.current?.abort();
      operation.current = undefined;
      showProgress('');
    },
    [options.revision],
  );

  async function dispatchGroup(
    action: GroupAction,
    cells: XYZ[],
    send: (a: GroupAction) => unknown,
  ) {
    const { prepareGroup, sourceKey, revision } = opts.current;
    if (prepareGroup) {
      const ready = await run('正在核对分组与目标位置的原始区块', async (signal) => {
        const scope = await prepareGroup(groupBounds(action, cells), signal);
        if (scope) action = { ...action, scope };
      });
      if (!ready) return;
      if (sourceKey !== opts.current.sourceKey || revision !== opts.current.revision) {
        say('工程已改变，请重新核对分组');
        return;
      }
    }
    if (action.op.kind === 'transform' && !action.op.copy && action.op.id === undefined)
      trackFirstGroup();
    if (action.op.kind === 'add' || action.op.kind === 'remove') trackFirstGroup(action.op.id);
    send(action);
  }
  function trackFirstGroup(membership?: number) {
    const cursor = opts.current.edit?.cursor,
      mark = present.current?.mark;
    if (cursor !== undefined && mark) queued.current = { cursor, batch: mark.batch, membership };
  }
  useEffect(() => {
    const edit = options.edit,
      prev = previous.current;
    previous.current = edit;
    if (!edit || edit.pending || edit.cursor === undefined || prev?.cursor === undefined) return;
    const step = edit.cursor,
      prior = prev.cursor;
    if (step === prior) {
      if (prev.pending) queued.current = undefined;
      return;
    }
    const base = present.current,
      requested = queued.current;
    queued.current = undefined;
    const back = step < prior;
    const cursor = back ? prior : step;
    const brush = brushes.current.get(cursor);
    if (
      brush &&
      base &&
      base.mark.digest === (back ? (brush.after ?? brush.before) : brush.before).digest
    ) {
      if (!back) for (const n of linked.current.keys()) if (n >= step) linked.current.delete(n);
      void run('正在核对地形与选区', async (signal) => {
        const p = opts.current;
        let mark = back ? brush.before : brush.after;
        let frame: Frame;
        if (mark) {
          frame = await replay(mark, p.observe, signal);
        } else {
          const src = await readFrame(p.observe, base.frame.bounds, signal);
          frame = await previewSelection(src, base.frame.draft, signal);
          await verifyBrushSelection(base.frame, frame);
          signal.throwIfAborted();
          mark = await bookmark(frame, crypto.randomUUID());
          signal.throwIfAborted();
          brush.after = mark;
        }
        signal.throwIfAborted();
        update({ frame, mark, revision: p.revision }, '已核对地形与选区，保留原手动修正');
      });
      return;
    }
    const record = linked.current.get(cursor);
    const membership =
      requested?.cursor === prior && requested.batch === base?.mark.batch
        ? requested.membership
        : record?.after?.batch === base?.mark.batch
          ? record?.membership
          : undefined;
    if (
      base &&
      membership &&
      changedMembership(prev.groups, edit.groups, membership, selectedWorld(base.frame))
    ) {
      if (!back) {
        for (const n of linked.current.keys()) if (n >= step) linked.current.delete(n);
        linked.current.set(step, { before: base.mark, after: base.mark, membership });
      }
      update(
        { ...base, revision: opts.current.revision },
        '已更新分组归属，所选方块位置和材质未变',
      );
      return;
    }
    if (back && record && base?.mark.batch === record.after?.batch) {
      const mark = record.before;
      void run('恢复移动前的选区', async (signal) => {
        const frame = mark ? await replay(mark, opts.current.observe, signal) : undefined;
        signal.throwIfAborted();
        update(
          frame && mark ? { frame, mark, revision: opts.current.revision } : undefined,
          '已恢复原选区和手动修正',
        );
      });
      return;
    }
    if (!base) return;
    const previousCells = selectedWorld(base.frame);
    const oldOwner = selectionOwner(prev.groups, previousCells);
    const firstMove =
      !back &&
      requested?.cursor === prior &&
      requested.batch === base.mark.batch &&
      step === prior + 1;
    const ownerId = oldOwner?.id ?? (firstMove ? step : undefined);
    const next = edit.groups?.find((g) => g.id === ownerId);
    const sameShape = next && selectionOwner([next], previousCells);
    const redo = record?.before?.batch === base.mark.batch && !back ? record : undefined;
    if (!back) for (const n of linked.current.keys()) if (n >= step) linked.current.delete(n);
    if (!next && !oldOwner) {
      if (!back && selectionOwner(edit.groups, previousCells)) {
        linked.current.set(step, { before: base.mark, after: base.mark });
        update({ ...base, revision: opts.current.revision }, '已按所选方块建立独立组', false);
        return;
      }
      if (!redo) return;
    }
    void run('核对组内方块', async (signal) => {
      let after: Live | undefined;
      if (redo?.after) {
        try {
          const frame = await replay(redo.after, opts.current.observe, signal);
          if (selectionOwner(edit.groups, selectedWorld(frame)))
            after = { frame, mark: redo.after, revision: opts.current.revision };
        } catch {
          signal.throwIfAborted();
        }
      }
      if (!after && sameShape) {
        try {
          const frame = await replay(base.mark, opts.current.observe, signal);
          after = { frame, mark: base.mark, revision: opts.current.revision };
        } catch {
          signal.throwIfAborted();
        }
      }
      if (!after && next) {
        const area = selectBounds(next.cells, 'visible', undefined, opts.current.limits);
        const src = await readContext(opts.current.observe, area, next.cells, signal);
        const frame = await previewSelection(src, { ...emptyDraft(), include: next.cells }, signal);
        after = {
          frame,
          mark: await bookmark(frame, crypto.randomUUID()),
          revision: opts.current.revision,
        };
      }
      signal.throwIfAborted();
      // A fresh branch may reuse the old cursor number. Do not let a
      // discarded redo select a different group or clear the current mask.
      if (!after && !next && !oldOwner) return;
      if (!back) {
        linked.current.set(step, { before: base.mark, after: after?.mark });
        if (linked.current.size > 128) linked.current.delete(linked.current.keys().next().value!);
      }
      update(after, after ? '已按独立组更新选区' : '组内已没有方块，已清空选区');
    });
  }, [options.edit?.cursor, options.edit?.pending, options.sourceKey]);
  function navigate(forward: boolean, expected?: Step) {
    const { past, future } = history.current;
    const from = forward ? future : past,
      to = forward ? past : future;
    const step = from.at(-1);
    if (!step || (expected && step !== expected)) return Promise.resolve(false);
    const mark = forward ? step.after : step.before;
    return run('正在核对选区历史', async (signal) => {
      const next = mark
        ? {
            frame: await replay(mark, opts.current.observe, signal),
            mark,
            revision: opts.current.revision,
          }
        : undefined;
      signal.throwIfAborted();
      from.pop();
      to.push(step);
      update(next, forward ? '已重做选区操作' : '已撤销选区操作');
    });
  }
  function commit(next: Live | undefined, label: string, message = label) {
    const { past, future } = history.current;
    const step = { before: present.current?.mark, after: next?.mark };
    past.push(step);
    future.length = 0;
    if (past.length > 128) past.shift();
    update(next, message);
    opts.current.onHistory?.({
      label,
      undo: () => navigate(false, step),
      redo: () => navigate(true, step),
    });
  }
  function clear() {
    if (operation.current) cancel();
    if (firstCorner) {
      corner(undefined);
      say('已取消第一角，原选区保留');
      return;
    }
    if (present.current) commit(undefined, '清空选区');
  }
  async function applyFrame(frame: Frame, label: string, signal: AbortSignal) {
    const p = opts.current;
    const result = await widen(frame, p.observe, p.limits, signal, showProgress);
    signal.throwIfAborted();
    const mark = await bookmark(result.frame, crypto.randomUUID());
    signal.throwIfAborted();
    commit(
      { frame: result.frame, mark, revision: p.revision },
      label,
      [label, result.rounds ? '已补读 ' + result.rounds + ' 次' : '', result.warning]
        .filter(Boolean)
        .join(' · '),
    );
    setRetry(result.stop);
  }
  function choose(
    tool: SelectionMode,
    points: XYZ[],
    remove = false,
    bounds?: ExtractionBox,
    replace = false,
  ) {
    if (
      (tool === 'building' || tool === 'object' || replace) &&
      operation.current &&
      progress !== '正在加入素材库'
    )
      cancel();
    return run('正在计算选区', async (signal) => {
      failAt(undefined);
      const p = opts.current;
      const prev =
        replace || tool === 'building' || tool === 'object' ? undefined : present.current;
      if (!prev && remove) throw Error('请先选中要扣除的方块');
      const area = selectBounds(points, tool, prev?.frame.bounds, p.limits);
      const src =
        prev && area === prev.frame.bounds && p.revision === prev.revision
          ? prev.frame.src
          : await readContext(p.observe, area, points, signal, prev?.frame.src);
      const hits = bounds ? boxSolids(src, bounds) : points;
      const draft = editDraft(prev?.frame.draft ?? emptyDraft(), tool, hits, remove);
      if (!draft.target && !draft.positive.length && !draft.include.length) {
        if (!prev) throw Error('请先建立选区');
        commit(undefined, '清空选区');
        return;
      }
      let frame: Frame;
      try {
        frame = await previewSelection(src, draft, signal);
      } catch (e) {
        signal.throwIfAborted();
        if (points.length === 1) failAt(points[0]);
        throw e;
      }
      const label =
        tool === 'building'
          ? '选中建筑'
          : tool === 'object'
            ? '选中内饰'
            : tool === 'single' || tool === 'visible' || tool === 'volume'
              ? remove
                ? '扣除方块'
                : replace
                  ? '替换选区'
                  : '补选方块'
              : tool === 'erase'
                ? '删除标记'
                : '添加' + marker[tool].label;
      await applyFrame(frame, label, signal);
    });
  }
  const manual = mode === 'single' || mode === 'visible' || mode === 'volume';
  function pick(at: XYZ, alt = false, direct?: 'building' | 'object') {
    if (direct) return choose(direct, [at]);
    if (mode === 'volume' && !alt) {
      if (!firstCorner) {
        if (operation.current) return Promise.resolve(false);
        corner(at);
        say('已定第一角 ' + at.join(', ') + '，可转动镜头后点对角');
        return Promise.resolve(true);
      }
      const a = firstCorner;
      return box([
        a.map((n, i) => Math.min(n, at[i]!)) as XYZ,
        a.map((n, i) => Math.max(n, at[i]!)) as XYZ,
      ]);
    }
    return choose(
      alt || manual ? 'single' : mode,
      [at],
      alt || (manual && action === 'subtract'),
      undefined,
      manual && !alt && action === 'replace',
    );
  }
  const selectGroup = (cells: XYZ[]) => choose('visible', cells, false, undefined, true);
  const select = (cells: XYZ[], alt = false) =>
    choose('visible', cells, alt || action === 'subtract', undefined, !alt && action === 'replace');
  const box = (bounds: ExtractionBox, alt = false) =>
    choose('volume', bounds, alt || action === 'subtract', bounds, !alt && action === 'replace');
  const config: SmartSelection | null =
    options.enabled || options.detailEnabled
      ? {
          mode: mode === 'visible' || mode === 'volume' ? mode : 'click',
          onPick: pick,
          onSelect: select,
          onBox: box,
          onError: say,
        }
      : null;
  function expand() {
    return run('正在复读原范围', async (signal) => {
      const base = present.current;
      if (!base) throw Error('请先建立选区');
      // Re-read the original extent before widening, including any unavailable
      // interior cells. No newly resolved hole is interpreted as known air.
      const src = await readFrame(opts.current.observe, base.frame.bounds, signal);
      const refreshed = await previewSelection(src, base.frame.draft, signal);
      trackTarget(base.frame, refreshed);
      await applyFrame(refreshed, '复核选区', signal);
    });
  }
  function confirm() {
    return run('正在复核选区', async (signal) => {
      const base = present.current;
      if (!base) throw Error('请先建立选区');
      const src = await readFrame(opts.current.observe, base.frame.bounds, signal, base.frame.src);
      const frame = await previewSelection(src, base.frame.draft, signal, true);
      const mark = await bookmark(frame, base.mark.batch);
      signal.throwIfAborted();
      if (mark.digest !== base.mark.digest) throw Error('选区已经变化，请先重新核对');
      commit({ frame, mark, revision: opts.current.revision }, '已确认选区');
    });
  }
  function asPart() {
    return run('正在检查局部素材', async (signal) => {
      const base = present.current;
      if (!base || !opts.current.finiteBlueprint || !opts.current.limits)
        throw Error('仅明确有限的蓝图可标记局部素材');
      const d = base.frame.draft;
      if (d.target || d.positive.length) throw Error('请先手动选取所需部分');
      const frame = await previewSelection(base.frame.src, { ...d, local: true }, signal);
      await applyFrame(frame, '仅取局部素材，需核对支撑与依附关系', signal);
    });
  }
  function save() {
    return run('正在加入素材库', async (signal) => {
      const base = present.current,
        { library, onSaved, observe } = opts.current;
      if (!library || !base || !base.mark.confirmed || base.mark.receipt)
        throw Error('请先确认新的选区并打开素材库');
      const frame = await replay(base.mark, observe, signal);
      const job = new SmartJob(frame.src, library);
      const result = await job.storeReviewed(
        frame.item,
        base.mark.batch,
        'part.' + base.mark.digest,
        signal,
      );
      signal.throwIfAborted();
      const receipt = { assetId: result.assetId, version: result.version, name: frame.item.name };
      const mark = { ...base.mark, receipt };
      const step = history.current.past.at(-1);
      if (step?.after === base.mark) step.after = mark;
      update({ ...base, mark }, receipt.name + ' 已加入素材库 · v' + receipt.version);
      onSaved?.(receipt);
    });
  }
  const frame = live?.frame;
  const selectedCells = useMemo(() => (frame ? selectedWorld(frame) : []), [frame]);
  const report = useMemo(
    () => (frame ? entityReport(frame.src, frame.item.cells) : undefined),
    [frame],
  );
  const colors = useMemo(() => {
    const map = new Map<string, number>();
    if (options.edit?.pending) return map;
    if (frame) {
      const { src, draft } = frame;
      const holes = new Set(src.holes.map((i) => key(pos(i, src.size, src.min))));
      for (const p of selectedCells) {
        const edge =
          frame.item.incomplete &&
          p.some((v, i) => v === frame.bounds[0][i] || v === frame.bounds[1][i]);
        const gap =
          holes.size &&
          p.some((_, i) =>
            [-1, 1].some((n) => {
              const neighbor: XYZ = [...p];
              neighbor[i] = neighbor[i]! + n;
              return holes.has(key(neighbor));
            }),
          );
        map.set(key(p), gap ? 0xff4242 : edge ? 0xff974b : 0x32adff);
      }
      if (wallOnly && frame.sharedReview?.length) {
        map.clear();
        for (const i of frame.sharedReview) map.set(key(pos(i, src.size, src.min)), 0xffc454);
      } else
        for (const role of groups)
          for (const at of draft[role]) map.set(key(at), marker[role].color);
      for (const [i] of report?.restricted ?? []) map.set(key(pos(i, src.size, src.min)), 0xff4242);
    }
    if (firstCorner) map.set(key(firstCorner), 0xca9bff);
    if (failedPoint) map.set(key(failedPoint), 0xff4242);
    return map;
  }, [frame, selectedCells, report, firstCorner, failedPoint, wallOnly, options.edit?.pending]);
  const receipt = live?.mark.receipt,
    incomplete = !!frame?.item.incomplete;
  const stale = !!live && live.revision !== options.revision;
  const restriction = frame && saveRestriction(frame.src, frame.item.cells, true);
  const blocked = report?.restricted[0];
  const boundary = useMemo(
    () =>
      frame?.item.incomplete
        ? selectedCells.find((p) =>
            p.some((v, i) => v === frame.bounds[0][i] || v === frame.bounds[1][i]),
          )
        : undefined,
    [frame, selectedCells],
  );
  const missing = useMemo(() => {
    if (!frame?.item.incomplete || !frame.src.holes.length) return;
    const members = new Set(selectedCells.map(key));
    for (const i of frame.src.holes) {
      const at = pos(i, frame.src.size, frame.src.min);
      if (
        at.some((_, axis) =>
          [1, -1].some((d) => {
            const p: XYZ = [...at];
            p[axis] = p[axis]! + d;
            return members.has(key(p));
          }),
        )
      )
        return at;
    }
  }, [frame, selectedCells]);
  const issueAt =
    failedPoint ??
    (frame && blocked ? pos(blocked[0], frame.src.size, frame.src.min) : (missing ?? boundary));
  const fileEdge = !!(
    incomplete &&
    options.finiteBlueprint &&
    options.limits &&
    frame &&
    !missing &&
    selectedCells.some((p) =>
      p.some((n, i) => n === options.limits!.min[i] || n === options.limits!.max[i]),
    )
  );
  const needsConfirm = !!frame && !live?.mark.confirmed && !incomplete && !stale && !restriction;
  const reason = busy
    ? progress
    : firstCorner
      ? '请点第二角，或取消第一角'
      : !frame
        ? '请先选择实心方块'
        : receipt
          ? '已入库 · ' + receipt.name + ' v' + receipt.version
          : stale
            ? '工程已变化，请重新核对选区'
            : restriction
              ? restriction +
                (blocked ? ' · ' + key(pos(blocked[0], frame.src.size, frame.src.min)) : '')
              : incomplete
                ? fileEdge
                  ? '文件里没有剩余部分。只取局部时，请明确手选所需方块。'
                  : retry === 'budget'
                    ? '达到单件读取上限，请缩小目标或分片选取'
                    : missing
                      ? '有一处缺失或无法读取 · ' + key(missing)
                      : '尚未读到完整边界，请扩框补读'
                : needsConfirm
                  ? frame.sharedReview?.length
                    ? '与邻铺共用 ' + frame.sharedReview.length + ' 格，请核对共墙'
                    : frame.item.reasons[0] || '请核对高亮并确认选区'
                  : !options.library
                    ? '素材库尚未就绪'
                    : '';
  const canTakePart = !!(
    frame &&
    options.finiteBlueprint &&
    options.limits &&
    incomplete &&
    !stale &&
    !frame.draft.target &&
    !frame.draft.positive.length &&
    !frame.src.holes.length &&
    selectedCells.some(
      (pt) =>
        inside(pt, frame.bounds) &&
        pt.some((v, i) => v === options.limits?.min[i] || v === options.limits?.max[i]),
    )
  );
  return {
    mode,
    dispatchGroup,
    canAssign:
      !!frame &&
      !busy &&
      !firstCorner &&
      !stale &&
      !restriction &&
      !frame.draft.target &&
      !frame.draft.positive.length &&
      !frame.draft.negative.length &&
      !frame.draft.shared.length &&
      !!frame.draft.include.length,
    canGroup:
      !!frame &&
      !busy &&
      !firstCorner &&
      !stale &&
      !incomplete &&
      !restriction &&
      ((!frame.draft.target && !frame.draft.positive.length) || !needsConfirm),
    wallOnly,
    showWall,
    setMode,
    manual,
    action,
    setAction,
    firstCorner,
    cancelCorner: () => {
      corner(undefined);
      say('已取消第一角');
    },
    issueAt,
    locate: issueAt && options.onLocate ? () => options.onLocate!(issueAt) : undefined,
    viewAsset: receipt && options.onViewAsset ? () => options.onViewAsset!(receipt) : undefined,
    requestUndo: options.onUndo ?? (() => navigate(false)),
    requestRedo: options.onRedo ?? (() => navigate(true)),
    fileEdge,
    retry,
    config: options.enabled ? config : null,
    detailConfig: (options.detailEnabled ?? options.enabled) && !busy && !stale ? config : null,
    recordedWorldStep,
    pick,
    add: (at: XYZ) => choose('single', [at], false, undefined, false),
    select,
    selectGroup,
    box,
    clear,
    busy,
    selectedCells,
    canUndo: !!history.current.past.length && !busy,
    canRedo: !!history.current.future.length && !busy,
    undo: () => navigate(false),
    redo: () => navigate(true),
    notice,
    colors,
    reason,
    receipt,
    count: selectedCells.length,
    needsConfirm,
    incomplete,
    canSave: !reason,
    progress,
    expand,
    confirm,
    save,
    cancel,
    frame,
    canTakePart,
    asPart,
    stale,
  };
}
export type EditorSelection = ReturnType<typeof useEditorSelection>;
