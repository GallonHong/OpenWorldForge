// Canonical 16-block pagination (matching owf_world::tools floor pagination), cross-partition
// deduplication, conflict rejection (zero partial writes), confirm-before-commit, and undo/redo.
import type {
  DistrictCandidateWrite,
  DistrictCellRecord,
  DistrictPreset,
  DistrictPreview,
  DistrictRevisions,
  EvaluationOrder,
  PageCoord,
  PageDiffSummary,
  PartitionBatch,
  ReconcileConflict,
  TriggerSource,
  Vec3,
} from './types';

export function coordKey(c: Vec3): string {
  return `${c[0]},${c[1]},${c[2]}`;
}

export function pageOf(c: Vec3): PageCoord {
  return [Math.floor(c[0] / 16), Math.floor(c[1] / 16), Math.floor(c[2] / 16)];
}

export function pageKey(p: PageCoord): string {
  return `${p[0]},${p[1]},${p[2]}`;
}

export function compareVec3(a: Vec3, b: Vec3): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export function comparePages(a: PageCoord, b: PageCoord): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Deterministic FNV-1a hex digest (cross-runtime Browser + Node 24, synchronous). */
export function canonicalWritesDigest(writes: readonly DistrictCandidateWrite[]): string {
  const payload = writes
    .map(
      (w) =>
        `${w.coord[0]},${w.coord[1]},${w.coord[2]}|${w.instanceId}|${w.partId}|${w.blockState}`,
    )
    .join('\n');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < payload.length; i++) {
    const ch = payload.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export interface ReconcileOptions {
  readonly expectedRevisions: DistrictRevisions;
  readonly currentRevisions: DistrictRevisions;
  readonly maxChangedCells: number;
  readonly order: EvaluationOrder;
  readonly trigger: TriggerSource;
  readonly preset: DistrictPreset;
  readonly label: string;
  readonly previewId: number;
}

/**
 * Reconcile cross-partition candidate writes into canonical page-ordered unique operations.
 * Same-instance identical-state overlaps deduplicate cleanly; ANY state mismatch, owner conflict,
 * protected-object hit, stale revision, or budget overflow rejects the WHOLE batch (zero partial writes).
 */
export function reconcileDistrictUpdates(
  worldCells: ReadonlyMap<string, DistrictCellRecord>,
  batches: readonly PartitionBatch[],
  options: ReconcileOptions,
): DistrictPreview {
  const conflicts: ReconcileConflict[] = [];
  if (
    options.expectedRevisions.projectRevision !== options.currentRevisions.projectRevision ||
    options.expectedRevisions.dependencyRevision !== options.currentRevisions.dependencyRevision
  ) {
    conflicts.push({
      coord: [0, 0, 0],
      kind: 'stale_revision',
      message: '工程或依赖修订已变更，旧预览失效（零写入）',
    });
  }

  const orderedBatches =
    options.order === 'reverse'
      ? [...batches].reverse()
      : options.order === 'whole'
        ? [
            {
              partitionId: 'whole',
              writes: batches.flatMap((b) => b.writes),
            },
          ]
        : [...batches];

  const accepted = new Map<string, DistrictCandidateWrite>();
  const dedupByPage = new Map<string, number>();
  let deduplicatedCount = 0;

  for (const batch of orderedBatches) {
    for (const w of batch.writes) {
      const k = coordKey(w.coord);
      const pk = pageKey(pageOf(w.coord));
      const existingCell = worldCells.get(k);

      // Protect distant hand-placed tree, shop container inventory, hand-edited window & locked lamps.
      if (existingCell?.protectedKind === 'tree') {
        conflicts.push({
          coord: w.coord,
          kind: 'protected_zone',
          message: `禁止改动保留手工树 (${w.coord.join(',')})`,
        });
        continue;
      }
      if (existingCell?.protectedKind === 'inventory') {
        conflicts.push({
          coord: w.coord,
          kind: 'inventory_protected',
          message: `禁止改动商铺容器库存 (${w.coord.join(',')})`,
        });
        continue;
      }
      if (existingCell?.protectedKind === 'hand_edit_window') {
        conflicts.push({
          coord: w.coord,
          kind: 'hand_edit_protected',
          message: `禁止改动玩家已修改橱窗 (${w.coord.join(',')})`,
        });
        continue;
      }
      if (existingCell?.protectedKind === 'locked_lamp') {
        conflicts.push({
          coord: w.coord,
          kind: 'protected_zone',
          message: `禁止改动锁定煤气灯 (${w.coord.join(',')})`,
        });
        continue;
      }

      if (
        existingCell &&
        existingCell.owner !== w.instanceId &&
        existingCell.owner !== 'world:road'
      ) {
        conflicts.push({
          coord: w.coord,
          kind: 'owner_conflict',
          message: `归属冲突：(${w.coord.join(',')}) 已归属 ${existingCell.owner}，拒绝由 ${w.instanceId} 覆写`,
        });
        continue;
      }

      const prev = accepted.get(k);
      if (!prev) {
        accepted.set(k, w);
      } else if (prev.instanceId === w.instanceId && prev.blockState === w.blockState) {
        deduplicatedCount += 1;
        dedupByPage.set(pk, (dedupByPage.get(pk) ?? 0) + 1);
        // Canonicalize provenance partition ID so forward/reverse/whole outputs are strictly identical.
        if (w.sourcePartition < prev.sourcePartition) {
          accepted.set(k, w);
        }
      } else if (prev.instanceId !== w.instanceId) {
        conflicts.push({
          coord: w.coord,
          kind: 'owner_conflict',
          message: `重叠区实例归属冲突：${prev.instanceId} 与 ${w.instanceId} 同时写入 (${w.coord.join(',')})`,
        });
      } else {
        conflicts.push({
          coord: w.coord,
          kind: 'state_mismatch',
          message: `重叠区方块状态不一致：${prev.blockState} vs ${w.blockState} @ (${w.coord.join(',')})`,
        });
      }
    }
  }

  // Canonical sort by page (x,y,z) then coord (x,y,z) so forward/reverse/whole are byte-identical!
  const sortedWrites = [...accepted.values()].sort((a, b) => {
    const pc = comparePages(pageOf(a.coord), pageOf(b.coord));
    return pc !== 0 ? pc : compareVec3(a.coord, b.coord);
  });

  if (sortedWrites.length > options.maxChangedCells) {
    conflicts.push({
      coord: sortedWrites[0]?.coord ?? [0, 0, 0],
      kind: 'budget_exceeded',
      message: `变更格数 ${sortedWrites.length} 超过预算 ${options.maxChangedCells}，整笔拒绝（零写入）`,
    });
  }

  const pageMap = new Map<string, { page: PageCoord; count: number }>();
  for (const w of sortedWrites) {
    const p = pageOf(w.coord);
    const pk = pageKey(p);
    const cur = pageMap.get(pk);
    if (cur) cur.count += 1;
    else pageMap.set(pk, { page: p, count: 1 });
  }
  const pageDiffs: PageDiffSummary[] = [...pageMap.entries()]
    .sort(([, a], [, b]) => comparePages(a.page, b.page))
    .map(([pk, info]) => ({
      page: info.page,
      pageKey: pk,
      changedCount: info.count,
      deduplicatedCount: dedupByPage.get(pk) ?? 0,
    }));

  const ok = conflicts.length === 0;
  return {
    previewId: options.previewId,
    label: options.label,
    trigger: options.trigger,
    order: options.order,
    preset: options.preset,
    revisions: { ...options.currentRevisions },
    canonicalPageOrder: pageDiffs.map((d) => d.page),
    pageDiffs,
    writes: ok ? sortedWrites : [],
    deduplicatedCount,
    conflicts,
    canonicalDigest: ok ? canonicalWritesDigest(sortedWrites) : 'rejected',
    ok,
    confirmed: false,
  };
}

interface WorldSnapshot {
  cells: Map<string, DistrictCellRecord>;
  revisions: DistrictRevisions;
}

/**
 * Transactional Riverbend session requiring explicit user confirmation before commit.
 */
export class DistrictScenarioSession {
  private cells: Map<string, DistrictCellRecord>;
  private revisions: DistrictRevisions = { projectRevision: 0, dependencyRevision: 1 };
  private history: WorldSnapshot[];
  private cursor = 0;
  private nextPreviewId = 1;
  private pending: DistrictPreview | null = null;

  constructor(initialCells: readonly DistrictCellRecord[]) {
    this.cells = new Map(initialCells.map((c) => [coordKey(c.coord), c]));
    this.history = [this.capture()];
  }

  private capture(): WorldSnapshot {
    return { cells: new Map(this.cells), revisions: { ...this.revisions } };
  }

  getRevisions(): DistrictRevisions {
    return { ...this.revisions };
  }

  getCells(): DistrictCellRecord[] {
    return [...this.cells.values()].sort((a, b) => compareVec3(a.coord, b.coord));
  }

  getCell(coord: Vec3): DistrictCellRecord | undefined {
    return this.cells.get(coordKey(coord));
  }

  getPending(): DistrictPreview | null {
    return this.pending;
  }

  canUndo(): boolean {
    return this.cursor > 0 && !this.pending;
  }

  stagePreview(
    batches: readonly PartitionBatch[],
    opts: Omit<ReconcileOptions, 'expectedRevisions' | 'currentRevisions' | 'previewId'>,
  ): DistrictPreview {
    const preview = reconcileDistrictUpdates(this.cells, batches, {
      ...opts,
      expectedRevisions: this.revisions,
      currentRevisions: this.revisions,
      previewId: this.nextPreviewId++,
    });
    this.pending = preview;
    return preview;
  }

  confirmPreview(previewId: number): DistrictPreview {
    if (!this.pending || this.pending.previewId !== previewId) {
      throw new Error('预览不存在或已取消');
    }
    if (!this.pending.ok) {
      throw new Error('存在冲突的预览不能确认提交');
    }
    this.pending = { ...this.pending, confirmed: true };
    return this.pending;
  }

  commitPreview(previewId: number): void {
    if (!this.pending || this.pending.previewId !== previewId) {
      throw new Error('预览不存在或已取消');
    }
    if (!this.pending.ok) {
      throw new Error('存在冲突的预览已整笔拒绝（零写入）');
    }
    if (!this.pending.confirmed) {
      throw new Error('仅在用户显式确认后才允许提交');
    }
    for (const w of this.pending.writes) {
      this.cells.set(coordKey(w.coord), {
        coord: w.coord,
        state: w.blockState,
        owner: w.instanceId,
      });
    }
    this.revisions = {
      ...this.revisions,
      projectRevision: this.revisions.projectRevision + 1,
    };
    this.pending = null;
    this.history = this.history.slice(0, this.cursor + 1);
    this.history.push(this.capture());
    this.cursor += 1;
  }

  cancelPreview(): void {
    this.pending = null;
  }

  undo(): void {
    if (this.cursor === 0) throw new Error('没有可撤销的操作');
    this.pending = null;
    this.cursor -= 1;
    const snap = this.history[this.cursor]!;
    this.cells = new Map(snap.cells);
    this.revisions = { ...snap.revisions };
  }
}
