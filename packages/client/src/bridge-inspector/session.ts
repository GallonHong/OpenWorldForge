// S06 session enforcing stale-preview rejection, cell-by-cell hand-edit conflict checks,
// ownership-scoped cleanup when moving bridges, and atomic undo/redo of blocks + bindings.
import type {
  BridgePreviewToken,
  CommitResult,
  HandEditedConflict,
  RepairOperation,
  RevisionVector,
  Vec3,
} from './types';

function ck(c: Vec3): string {
  return `${c[0]},${c[1]},${c[2]}`;
}

interface Snapshot {
  blocks: Map<string, string>;
  owners: Map<string, string>;
  revisions: RevisionVector;
}

export class BridgeInspectorSession {
  private blocks = new Map<string, string>();
  private owners = new Map<string, string>();
  private revisions: RevisionVector = {
    projectRevision: 0,
    assetVersion: 1,
    roadRevision: 1,
    terrainRevision: 1,
  };
  private history: Snapshot[] = [];
  private cursor = 0;
  private nextPreviewId = 1;
  private activePreview: BridgePreviewToken | null = null;

  constructor(
    initialBlocks: readonly { coord: Vec3; state: string; owner: string }[],
    initialRevisions?: Partial<RevisionVector>,
  ) {
    for (const item of initialBlocks) {
      const k = ck(item.coord);
      this.blocks.set(k, item.state);
      this.owners.set(k, item.owner);
    }
    if (initialRevisions) this.revisions = { ...this.revisions, ...initialRevisions };
    this.history = [this.capture()];
  }

  private capture(): Snapshot {
    return {
      blocks: new Map(this.blocks),
      owners: new Map(this.owners),
      revisions: { ...this.revisions },
    };
  }

  private restore(snap: Snapshot): void {
    this.blocks = new Map(snap.blocks);
    this.owners = new Map(snap.owners);
    this.revisions = { ...snap.revisions };
  }

  getRevisions(): RevisionVector {
    return { ...this.revisions };
  }

  getBlock(coord: Vec3): { state: string | null; owner: string | null } {
    const k = ck(coord);
    return { state: this.blocks.get(k) ?? null, owner: this.owners.get(k) ?? null };
  }

  getActivePreview(): BridgePreviewToken | null {
    return this.activePreview;
  }

  canUndo(): boolean {
    return this.cursor > 0 && !this.activePreview;
  }

  /** Record a player hand-edit (e.g. modifying a bridge window or abutment). */
  applyHandEdit(coord: Vec3, state: string): void {
    const k = ck(coord);
    this.blocks.set(k, state);
    this.owners.set(k, 'player:hand_edit');
    this.revisions = { ...this.revisions, projectRevision: this.revisions.projectRevision + 1 };
    this.pushHistory();
  }

  /** Simulate external road change that must invalidate any stale bridge preview. */
  mutateRoadRevision(): void {
    this.revisions = {
      ...this.revisions,
      roadRevision: this.revisions.roadRevision + 1,
      projectRevision: this.revisions.projectRevision + 1,
    };
  }

  /** Create a revision-bound preview proposing writes and ownership-scoped cleanup. */
  createPreview(
    instanceId: string,
    label: string,
    operations: readonly RepairOperation[],
    ownedCellsToClear: readonly Vec3[] = [],
  ): BridgePreviewToken {
    const handEditedConflicts: HandEditedConflict[] = [];
    for (const op of operations) {
      const k = ck(op.coord);
      const owner = this.owners.get(k);
      if (owner && owner !== instanceId && owner.startsWith('player:')) {
        handEditedConflicts.push({
          coord: op.coord,
          owner,
          currentState: this.blocks.get(k) ?? 'minecraft:air',
          candidateState: op.blockState,
          reason: '目标格为玩家手工修改，保留原状并报告冲突',
        });
      }
    }
    const token: BridgePreviewToken = {
      previewId: this.nextPreviewId++,
      instanceId,
      label,
      revisions: { ...this.revisions },
      operations,
      ownedCellsToClear: ownedCellsToClear.filter((c) => this.owners.get(ck(c)) === instanceId),
      handEditedConflicts,
      cancellable: true,
    };
    this.activePreview = token;
    return token;
  }

  cancelPreview(): void {
    this.activePreview = null;
  }

  commitPreview(token: BridgePreviewToken): CommitResult {
    const r = this.revisions;
    if (
      token.revisions.projectRevision !== r.projectRevision ||
      token.revisions.assetVersion !== r.assetVersion ||
      token.revisions.roadRevision !== r.roadRevision ||
      token.revisions.terrainRevision !== r.terrainRevision
    ) {
      return {
        ok: false,
        code: 'stale_preview',
        message: '工程或道路修订已变化，旧预览已失效（零写入）',
        revisions: this.getRevisions(),
        appliedCount: 0,
        clearedOwnedCount: 0,
        conflicts: token.handEditedConflicts,
      };
    }
    if (token.handEditedConflicts.length > 0) {
      return {
        ok: false,
        code: 'hand_edit_conflict',
        message: `存在 ${token.handEditedConflicts.length} 处手工修改冲突，整笔拒绝（零写入）`,
        revisions: this.getRevisions(),
        appliedCount: 0,
        clearedOwnedCount: 0,
        conflicts: token.handEditedConflicts,
      };
    }
    if (!this.activePreview || this.activePreview.previewId !== token.previewId) {
      return {
        ok: false,
        code: 'no_preview',
        message: '预览已取消或不存在',
        revisions: this.getRevisions(),
        appliedCount: 0,
        clearedOwnedCount: 0,
        conflicts: [],
      };
    }

    let clearedOwnedCount = 0;
    for (const c of token.ownedCellsToClear) {
      const k = ck(c);
      if (this.owners.get(k) === token.instanceId) {
        this.blocks.delete(k);
        this.owners.delete(k);
        clearedOwnedCount += 1;
      }
    }
    let appliedCount = 0;
    for (const op of token.operations) {
      const k = ck(op.coord);
      this.blocks.set(k, op.blockState);
      this.owners.set(k, token.instanceId);
      appliedCount += 1;
    }
    this.activePreview = null;
    this.revisions = { ...this.revisions, projectRevision: this.revisions.projectRevision + 1 };
    this.pushHistory();
    return {
      ok: true,
      message: `已应用 ${appliedCount} 格并清理原实例归属 ${clearedOwnedCount} 格`,
      revisions: this.getRevisions(),
      appliedCount,
      clearedOwnedCount,
      conflicts: [],
    };
  }

  private pushHistory(): void {
    this.history = this.history.slice(0, this.cursor + 1);
    this.history.push(this.capture());
    this.cursor += 1;
  }

  undo(): void {
    if (this.cursor === 0) throw new Error('没有可撤销的操作');
    this.activePreview = null;
    this.cursor -= 1;
    this.restore(this.history[this.cursor]!);
  }
}
