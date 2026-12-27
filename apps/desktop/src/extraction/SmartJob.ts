import { extractionRequest as invoke } from '../../../../packages/client/src/extraction/desktop';
import type { AssetLibraryStore, PackSource } from '@owf/client';
import {
  sourceBlocks,
  crop,
  encodePart,
  saveExtraction,
  type Snapshot,
  type Block,
} from '../../../../packages/client/src/extraction';
import {
  loadCheckpoint,
  saveCheckpoint,
} from '../../../../packages/client/src/extraction/checkpoint';
import type {
  BenchmarkReply,
  BenchmarkRequest,
} from '../../../../packages/client/src/extraction/benchmark';
import { openGuide, type Connection } from './smart-mcp';
import { extractionModes } from '../../../../packages/client/src/world-browser/extraction';
import {
  saveRestriction,
  trainingWarning,
} from '../../../../packages/client/src/extraction/entity-policy';

export type SmartCandidate = {
  floors?: number;
  recommendedPins?: number;
  suggested?: { positive: number[]; negative: number[]; shared: number[] };
  guidance?: { positive: number[]; negative: number[]; shared: number[]; edited?: boolean };
  id: string;
  name: string;
  kind: 'building' | 'unit' | 'space' | 'object' | 'set';
  parent: string | null;
  cells: number[];
  reasons: string[];
  evidence: string[];
  manual: boolean;
  incomplete: boolean;
};
export type SmartAction = {
  op:
    | 'focus'
    | 'guide'
    | 'suggest'
    | 'split'
    | 'merge'
    | 'add'
    | 'subtract'
    | 'share'
    | 'confirm'
    | 'undo'
    | 'redo'
    | 'scan';
  ids?: string[];
  pinBudget?: number;
  anchorRequest?: { targetId?: string; autoFill?: number };
  slots?: number[];
  negative?: number[];
  shared?: number[];
  automatic?: boolean;
};
type ReviewView = {
  revision: number;
  candidates: SmartCandidate[];
  history: SmartAction[];
  canRedo: boolean;
  redoHistory: SmartAction[];
};
export type SmartState = ReviewView & {
  batchId: string;
  busy: boolean;
  notice: string;
  logs: string[];
  saved: string[];
  stopped: boolean;
  undone: boolean;
  connection?: { port: number; secret: string; expiresAt: number };
};
type Checkpoint = {
  version: 1;
  history: SmartAction[];
  redoHistory?: SmartAction[];
  batchId: string;
  logs: string[];
  stopped: boolean;
  initial: SmartAction[];
  revision: number;
  pending: string[];
  operations: Record<string, { key: string; result: Record<string, unknown> }>;
};
export const snapshotHash = async (data: unknown) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(data))),
    ),
    (b) => b.toString(16).padStart(2, '0'),
  ).join('');
export const explain = (error: unknown) => (error instanceof Error ? error.message : String(error));
const empty: SmartState = {
  revision: 0,
  candidates: [],
  history: [],
  canRedo: false,
  redoHistory: [],
  batchId: '',
  busy: false,
  notice: '',
  logs: [],
  saved: [],
  stopped: false,
  undone: false,
};

export class SmartJob {
  readonly blocks: Block[];
  private state = empty;
  private listeners = new Set<() => void>();
  private scope = '';
  private key = '';
  private digest = '';
  get snapshotDigest() {
    return this.digest;
  }
  async benchmark(request: BenchmarkRequest, save = false): Promise<BenchmarkReply> {
    const scope = this.scope,
      { revision, busy, connection, undone } = this.state;
    if (!scope || !revision || busy || connection || undone)
      throw Error('请在就绪的本地批次中进行基准');
    const { reference, assisted, score, pointCurve, path } = await invoke<
      BenchmarkReply & { path?: string }
    >('review_benchmark', {
      scope,
      revision,
      request: { ...request, snapshotDigest: this.digest, save },
    });
    if (this.scope !== scope || revision !== this.state.revision)
      throw Error('基准已过期，请重新评测');
    const basename = save ? path?.split(/[\\/]/).pop() : undefined;
    return {
      reference,
      assisted,
      score,
      ...(pointCurve ? { pointCurve } : {}),
      ...(basename && /^benchmark-\d+\.json$/.test(basename) ? { basename } : {}),
    };
  }
  private connection?: Connection;
  private work?: AbortController;
  private checkpointWrite: Promise<void> = Promise.resolve();
  private initial: SmartAction[] = [];
  private pending: string[] = [];
  private inflight = new Map<string, { key: string; result: Promise<Record<string, unknown>> }>();
  private operations: Checkpoint['operations'] = {};
  private solid = new Map<number, Block>();
  private readonly palette: string[];
  constructor(
    readonly src: Snapshot,
    private library: AssetLibraryStore,
  ) {
    this.blocks = sourceBlocks(src);
    this.palette = src.palette.map((b) => b.id);
    for (const block of this.blocks) {
      this.solid.set(block.index, block);
      this.palette[block.palette] = block.state;
    }
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.state;
  private patch(update: Partial<SmartState>) {
    this.state = { ...this.state, ...update };
    for (const f of this.listeners) f();
  }
  private note(notice: string) {
    this.patch({ notice, logs: [...this.state.logs.slice(-99), notice] });
  }
  private async persist() {
    if (!this.key || !this.state.batchId || !this.scope) return;
    const { batchId, logs, history, stopped } = this.state;
    const data: Checkpoint = {
      version: 1,
      revision: this.state.revision,
      batchId,
      history,
      redoHistory: this.state.redoHistory,
      logs,
      stopped,
      initial: this.initial,
      pending: this.pending,
      operations: this.operations,
    };
    const key = this.key;
    this.checkpointWrite = this.checkpointWrite
      .catch(() => {})
      .then(() => saveCheckpoint(key, data));
    await this.checkpointWrite;
  }
  candidate(id: string) {
    const found = this.state.candidates.find((c) => c.id === id);
    if (!found) throw Error('候选已变化，请刷新清单');
    return found;
  }
  group(item: SmartCandidate) {
    return item.cells.map((slot) => {
      const b = this.solid.get(slot);
      if (!b) throw Error('对象包含未知方块');
      return b;
    });
  }
  private async opKey(item: SmartCandidate) {
    return 'part.' + (await snapshotHash([this.key, this.state.batchId, item.kind, item.cells]));
  }
  private async savedIds(view: ReviewView) {
    const receipts = new Set(
      (await this.library.extractionReceipts(this.state.batchId)).map((r) => r.opId),
    );
    return receipts.size
      ? (
          await Promise.all(
            view.candidates
              .filter(
                (c) =>
                  !c.incomplete && !c.reasons.length && !saveRestriction(this.src, c.cells, true),
              )
              .map(async (c) => (receipts.has(await this.opKey(c)) ? c.id : '')),
          )
        ).filter(Boolean)
      : [];
  }
  private begin(history: SmartAction[], restoreRevision?: number, redoHistory: SmartAction[] = []) {
    const { min, size, cells } = this.src;
    return invoke<ReviewView>('start_recognition', {
      scope: this.scope,
      restoreRevision,
      redoHistory,
      benchmarkSource: {
        snapshotDigest: this.digest,
        restricted: this.src.restricted?.map(([i]) => i) ?? [],
      },
      input: { min, size, cells, palette: this.palette, history },
    });
  }
  async open(focus: number | undefined = this.src.focusSlot, fresh = false) {
    this.close();
    const scope = (this.scope = crypto.randomUUID());
    this.patch({ ...empty, connection: undefined, busy: true, notice: '正在读取局部结构…' });
    try {
      const { fingerprint, source, min, size, cells, holes, entities, dataVersion } = this.src;
      const hash = await snapshotHash([
        source.platform,
        source.dimension,
        fingerprint,
        focus,
        min,
        size,
        cells,
        holes,
        this.palette,
        entities,
        dataVersion,
        ...(this.src.mode
          ? [
              this.src.mode,
              !!this.src.geometry,
              this.src.restricted,
              this.src.stripped,
              this.src.entityTypes,
              this.src.entityVersions,
              this.src.entityPairs,
            ]
          : []),
      ]);
      if (scope !== this.scope) return;
      // Candidate ids are positional. Never replay older scan history against
      // a different building partition, including strict and editor snapshots.
      this.digest = hash;
      this.key = 'owf.p134.topology-v4.' + hash;
      let last = (!fresh ? await loadCheckpoint(this.key) : null) as Checkpoint | null;
      if (last?.version !== 1 || (await this.library.extractionUndone(last.batchId))) last = null;
      if (scope !== this.scope) return;
      this.operations = last?.operations ?? {};
      this.pending = last?.pending ?? [];
      this.initial =
        last?.initial ?? (focus === undefined ? [] : [{ op: 'focus', slots: [focus] }]);
      this.patch({
        batchId: last?.batchId ?? crypto.randomUUID(),
        logs: last?.logs ?? [],
        stopped: last?.stopped ?? false,
      });
      const view = await this.begin(
        last?.history ?? this.initial,
        last?.revision,
        last?.redoHistory,
      );
      if (scope !== this.scope) return;
      if (!this.initial.length) this.initial = view.history.slice(0, 1);
      const saved = await this.savedIds(view);
      if (scope !== this.scope) return;
      this.patch({ ...view, saved });
      this.note(
        (last ? '已恢复批次 · ' : '识别完成 · ') +
          view.candidates.length +
          ' 个候选' +
          (this.pending.length ? '，可继续未完成项' : ''),
      );
      await this.persist();
    } catch (e) {
      if (scope === this.scope) this.patch({ notice: explain(e) });
    } finally {
      if (scope === this.scope) this.patch({ busy: false });
    }
  }
  close() {
    this.work?.abort();
    this.inflight.clear();
    this.disableMcp();
    const scope = this.scope;
    this.scope = '';
    if (scope) void invoke('end_recognition', { scope }).catch(() => {});
  }
  private async scoped<T>(
    fn: (signal: AbortSignal) => Promise<T>,
    external?: AbortSignal,
  ): Promise<T> {
    if (!this.scope || this.state.busy || !this.state.revision)
      throw Error('工作台尚未就绪，请稍后再试');
    if (this.state.undone) throw Error('该批已撤销，请新建批次');
    const ctrl = (this.work = new AbortController());
    const abort = () => ctrl.abort();
    external?.addEventListener('abort', abort, { once: true });
    const scope = this.scope;
    this.patch({ busy: true });
    try {
      external?.throwIfAborted();
      return await fn(ctrl.signal);
    } catch (e) {
      if (scope === this.scope) this.note(ctrl.signal.aborted ? '任务已停止' : explain(e));
      throw e;
    } finally {
      external?.removeEventListener('abort', abort);
      if (scope === this.scope) {
        this.work = undefined;
        try {
          await this.persist();
        } catch (e) {
          if (scope === this.scope) this.note('断点保存失败 · ' + explain(e));
        } finally {
          if (scope === this.scope) this.patch({ busy: false });
        }
      }
    }
  }
  async edit(action: SmartAction, signal?: AbortSignal) {
    return this.scoped(async (cancel) => {
      const scope = this.scope;
      const old = this.state;
      if (old.stopped) throw Error('批次已暂停，请先继续');
      const view = await invoke<ReviewView>('review_candidates', {
        scope: this.scope,
        revision: old.revision,
        action,
      });
      const saved = await this.savedIds(view).catch(() => [] as string[]);
      if (cancel.aborted && this.scope === scope) {
        const restored = await this.begin(old.history, old.revision, old.redoHistory);
        if (this.scope === scope) this.patch(restored);
      }
      cancel.throwIfAborted();
      this.pending = [];
      this.patch({ ...view, saved });
      this.note(
        (action.automatic ? 'MCP · ' : '') +
          {
            scan: '重新识别',
            confirm: '确认复核',
            focus: '识别内饰',
            guide: '三维蒙版',
            suggest: '从自动分栋生成蒙版',
            split: '拆分',
            merge: '合并',
            share: '共享',
            subtract: '扣除',
            add: '补选',
            undo: '撤销',
            redo: '重做',
          }[action.op] +
          ' · ' +
          (action.ids?.join('、') || '当前范围') +
          ' · r' +
          view.revision,
      );
      return view;
    }, signal);
  }
  async advice(revision: number, targetId?: string, candidateId?: string) {
    const scope = this.scope;
    const probe = await invoke<Record<string, unknown>>('recognition_advice', {
      scope,
      revision,
      targetId,
      candidateId,
    });
    if (scope !== this.scope || revision !== this.state.revision)
      throw Error('观察已过期，请重新取景');
    return probe;
  }
  private encode(item: SmartCandidate) {
    const blocked = saveRestriction(this.src, item.cells, false);
    if (blocked) throw Error(blocked);
    if (item.incomplete || item.reasons.length) throw Error('该对象需要复核');
    const part = crop(this.src, this.group(item), false, true);
    if (part.cells.length > 65536 || part.holes.length + part.cells.length > 1_000_000)
      throw Error('对象超出单件预算');
    return encodePart(this.src, part);
  }
  async exportGuidance(id: string) {
    return this.scoped(async (cancel) => {
      const item = this.candidate(id);
      if (
        this.state.stopped ||
        !item.guidance ||
        !item.manual ||
        item.reasons.length ||
        item.incomplete
      )
        throw Error('请先人工确认完整的三维蒙版');
      const blocked = saveRestriction(this.src, item.cells, false);
      if (blocked) throw Error(blocked);
      const sourceGroup = await snapshotHash([
        this.src.source.platform,
        this.src.source.dimension,
        this.src.source.sourceId,
      ]);
      cancel.throwIfAborted();
      const path = await invoke<string>('save_mask_trace', {
        scope: this.scope,
        revision: this.state.revision,
        candidateId: id,
        source: {
          sourceGroup,
          ...(this.src.mode
            ? {
                mode: this.src.mode,
                restricted: this.src.restricted ?? [],
                stripped: this.src.stripped ?? [],
                entityTypes: this.src.entityTypes ?? [],
              }
            : {}),
          platform: this.src.source.platform,
          dimension: this.src.source.dimension,
        },
      });
      if (!cancel.aborted) {
        this.note('标注记录已导出');
        this.patch({ notice: '标注记录已导出 · ' + path });
      }
      return path;
    });
  }
  async saveCopy(id: string) {
    return this.scoped(async (cancel) => {
      if (this.state.stopped) throw Error('请先继续批次');
      const { bytes } = await this.encode(this.candidate(id));
      cancel.throwIfAborted();
      const path = await saveExtraction(bytes);
      if (!cancel.aborted) this.note('已导出本地副本 · ' + this.candidate(id).name);
      return path;
    });
  }
  // Both the detached editor and the batch studio use the same cropped
  // structure, native entity checks, encoding and idempotent library write.
  async storeReviewed(item: SmartCandidate, batchId: string, opId: string, cancel: AbortSignal) {
    cancel.throwIfAborted();
    const blocked = saveRestriction(this.src, item.cells, true);
    if (blocked) throw Error(blocked);
    const { bytes, ext } = await this.encode(item);
    cancel.throwIfAborted();
    const type = {
      building: '建筑',
      unit: '店铺',
      space: '共用空间',
      object: '内饰',
      set: item.name === '局部素材' || item.name === '手动选区' ? '局部素材' : '家具组合',
    }[item.kind];
    return this.library.storeExtracted(
      batchId,
      opId,
      {
        name: item.name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) + ext,
        bytes,
        tags: [
          '建筑提取',
          type,
          ...(this.src.mode ? [extractionModes[this.src.mode] + '模式'] : []),
        ],
      },
      cancel,
    );
  }
  async store(ids: string[], signal?: AbortSignal) {
    return this.scoped(async (cancel) => {
      if (this.state.stopped) throw Error('批次已暂停，请先继续');
      if (this.src.mode === 'training') throw Error(trainingWarning);
      if (!ids.length || new Set(ids).size !== ids.length) throw Error('请选择不同的候选');
      const scope = this.scope,
        batchId = this.state.batchId;
      const items = ids.map((id) => this.candidate(id));
      const stored: string[] = [],
        skipped: { id: string; reason: string }[] = [];
      this.pending = ids.slice();
      await this.persist();
      for (const item of items) {
        cancel.throwIfAborted();
        const blocked = saveRestriction(this.src, item.cells, true);
        if (blocked || item.incomplete || item.reasons.length) {
          skipped.push({ id: item.id, reason: blocked || item.reasons.join('、') || '范围不完整' });
          continue;
        }
        try {
          const opId = await this.opKey(item);
          const result = await this.storeReviewed(item, batchId, opId, cancel);
          if (scope !== this.scope) throw Error('批次已切换');
          stored.push(item.id);
          this.patch({ saved: [...new Set([...this.state.saved, item.id])] });
          this.note(item.name + ' 已加入素材库 · ' + result.assetId + ' v' + result.version);
        } catch (e) {
          cancel.throwIfAborted();
          skipped.push({ id: item.id, reason: explain(e) });
        }
        this.pending = this.pending.filter((id) => !stored.includes(id));
        await this.persist();
      }
      cancel.throwIfAborted();
      this.pending = skipped.map((s) => s.id);
      // Keep the same geometry deduplication on initial store, edit and restart.
      if (stored.length) {
        const saved = await this.savedIds(this.state).catch(() => this.state.saved);
        if (scope !== this.scope) throw Error('批次已切换');
        this.patch({ saved });
      }
      this.note(
        '已入库 ' +
          stored.length +
          ' 件 · 待处理 ' +
          skipped.length +
          ' 件' +
          (skipped[0] ? ' · ' + skipped[0].reason : ''),
      );
      return { stored, skipped };
    }, signal);
  }
  async stop() {
    if (this.state.undone || !this.scope) return;
    this.work?.abort();
    this.patch({ stopped: true });
    this.note('已暂停 · 已完成的素材保留');
    await this.persist();
  }
  async resume() {
    if (this.state.busy || this.state.undone) return;
    const scope = this.scope;
    this.patch({ stopped: false });
    this.note('继续处理本批');
    await this.persist();
    if (scope === this.scope && this.pending.length) await this.store(this.pending);
  }
  async undoBatch(signal?: AbortSignal) {
    if (this.state.undone) return { removed: 0, preserved: 0 };
    return this.scoped(async (cancel) => {
      const scope = this.scope;
      const result = await this.library.undoExtraction(this.state.batchId, cancel);
      if (this.scope !== scope) throw Error('批次已切换');
      const log = this.state.history.slice();
      while (log.length > 1 && log.at(-1)?.automatic) log.pop();
      const retained = log.some((a) => a.automatic);
      this.pending = [];
      this.patch({ undone: true, stopped: true, saved: [] });
      if (log.length < this.state.history.length) {
        const view = await this.begin(log, this.state.revision + 1);
        if (this.scope !== scope) throw Error('批次已切换');
        this.patch(view);
      }
      this.note(
        '撤回 ' +
          result.removed +
          ' 件 · 保留 ' +
          result.preserved +
          ' 件已使用或有变更的素材' +
          (retained ? ' · 已保留后续人工修正依赖的选择' : ''),
      );
      return result;
    }, signal);
  }
  async enableMcp(packs: readonly PackSource[] = []) {
    if (this.state.busy || this.state.undone || !this.state.revision) throw Error('请先完成识别');
    this.disableMcp();
    const scope = this.scope;
    const bridge = await openGuide(this, () => this.disableMcp(), packs);
    if (!scope || this.scope !== scope) {
      bridge.close();
      return;
    }
    this.connection = bridge;
    this.patch({ connection: bridge.info });
  }
  disableMcp() {
    this.connection?.close();
    this.connection = undefined;
    if (this.state.connection) this.patch({ connection: undefined });
  }
  async replay(opId: string, args: unknown, run: () => Promise<Record<string, unknown>>) {
    // Reserve before the first side effect. A second client may retry while
    // the first one is awaiting IndexedDB or correcting a candidate.
    const scope = this.scope,
      batch = this.state.batchId;
    const name = 'op.' + opId;
    const key = await snapshotHash(args);
    const check = () => {
      if (!scope || scope !== this.scope || batch !== this.state.batchId)
        throw Error('旧批次请求已失效');
    };
    check();
    const prior = this.operations[name] ?? this.inflight.get(name);
    if (prior) {
      if (prior.key !== key) throw Error('操作编号已用于不同的请求');
      const result = await prior.result;
      check();
      if (this.state.undone && !result.undone) throw Error('批次已撤销');
      // An idempotent reply describes the original operation. After undo
      // and branching its candidate ID can be reused for a different mask.
      if (result.mask && result.revision !== this.state.revision) {
        return {
          ...result,
          replayed: true,
          stale: true,
          currentRevision: this.state.revision,
          next: '这是历史回执，不能继续操作旧蒙版编号。请重新 observe。',
        };
      }
      return { ...result, replayed: true };
    }
    if (Object.keys(this.operations).length + this.inflight.size >= 256)
      throw Error('单批次操作超过上限');
    const execute = async () => {
      const result = await run();
      check();
      this.operations = { ...this.operations, [name]: { key, result } };
      await this.persist();
      return result;
    };
    const result = execute();
    this.inflight.set(name, { key, result });
    try {
      return await result;
    } finally {
      if (scope === this.scope) this.inflight.delete(name);
    }
  }
}
