// Warehouse fixtures, entrance transform math, bounded alternative planner, and undoable review session.
import type {
  PlacementCandidate,
  PlacementContext,
  PlacementPlanResult,
  Point2,
  Point3,
  RotationDeg,
  WarehouseAssetMaster,
} from './types';

function p2Key([x, z]: Point2): string {
  return `${x},${z}`;
}

export const WAREHOUSE_FIXTURES = Object.freeze({
  annotated_single_entrance: {
    id: 'wh-single',
    version: 1,
    footprint: [5, 5] as const,
    entrances: [[2, 0]] as readonly Point2[],
  } satisfies WarehouseAssetMaster,
  missing_entrance: {
    id: 'wh-no-door',
    version: 1,
    footprint: [5, 5] as const,
    entrances: [] as readonly Point2[],
  } satisfies WarehouseAssetMaster,
  dual_entrance: {
    id: 'wh-dual',
    version: 2,
    footprint: [5, 5] as const,
    entrances: [
      [2, 0],
      [2, 4],
    ] as readonly Point2[],
  } satisfies WarehouseAssetMaster,
  manual_porch_conflict: {
    id: 'wh-porch',
    version: 1,
    footprint: [5, 5] as const,
    entrances: [[2, 0]] as readonly Point2[],
  } satisfies WarehouseAssetMaster,
});

export function transformEntranceOffset(
  entrance: Point2,
  footprint: readonly [number, number],
  rotation: RotationDeg,
  mirrored: boolean,
): Point2 {
  const [w, l] = footprint;
  const mx = mirrored ? w - 1 - entrance[0] : entrance[0];
  const mz = entrance[1];
  switch (rotation) {
    case 0:
      return [mx, mz];
    case 90:
      return [l - 1 - mz, mx];
    case 180:
      return [w - 1 - mx, l - 1 - mz];
    case 270:
      return [mz, w - 1 - mx];
  }
}

type PathSearchResult =
  | { readonly status: 'found'; readonly path: Point2[]; readonly checkedNodes: number }
  | { readonly status: 'exhausted'; readonly checkedNodes: number }
  | { readonly status: 'no_path'; readonly checkedNodes: number };

function findManhattanPath(
  start: Point2,
  goal: Point2,
  blocked: ReadonlySet<string>,
  water: ReadonlySet<string>,
  remainingBudget: number,
): PathSearchResult {
  const queue: Array<{ p: Point2; path: Point2[] }> = [{ p: start, path: [start] }];
  const visited = new Set<string>([p2Key(start)]);
  let checkedNodes = 0;

  while (queue.length > 0) {
    if (checkedNodes >= remainingBudget) {
      return { status: 'exhausted', checkedNodes };
    }
    const cur = queue.shift()!;
    checkedNodes += 1;
    if (cur.p[0] === goal[0] && cur.p[1] === goal[1]) {
      return { status: 'found', path: cur.path, checkedNodes };
    }
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const next: Point2 = [cur.p[0] + dx, cur.p[1] + dz];
      if (Math.abs(next[0] - start[0]) + Math.abs(next[1] - start[1]) > 24) continue;
      const k = p2Key(next);
      if (visited.has(k) || blocked.has(k) || water.has(k)) continue;
      visited.add(k);
      queue.push({ p: next, path: [...cur.path, next] });
    }
  }
  return { status: 'no_path', checkedNodes };
}

/**
 * Generates up to 3 distinct feasible warehouse placements using a single request-wide search budget
 * without mutating the master asset, deep strata (y < foundationMinY), water, or manual porch blocks.
 */
export function planWarehousePlacement(
  master: WarehouseAssetMaster,
  origin: Point3,
  ctx: PlacementContext,
): PlacementPlanResult {
  if (ctx.baseRevision !== ctx.expectedRevision) {
    return {
      ok: false,
      zeroWrite: true,
      code: 'stale_request',
      alternatives: [],
      blockedCoords: [],
      checkedNodes: 0,
      searchExhausted: false,
      message: `请求已过期（期望 r${ctx.expectedRevision}，当前 r${ctx.baseRevision}）`,
    };
  }
  if (master.entrances.length === 0) {
    return {
      ok: false,
      zeroWrite: true,
      code: 'missing_entrance_marker',
      alternatives: [],
      blockedCoords: [],
      checkedNodes: 0,
      searchExhausted: false,
      message: '仓库母版缺少入口标记，无法规划接路',
    };
  }
  if (!Number.isSafeInteger(ctx.searchBudget) || ctx.searchBudget <= 0) {
    return {
      ok: false,
      zeroWrite: true,
      code: 'search_budget_exceeded',
      alternatives: [],
      blockedCoords: [],
      checkedNodes: 0,
      searchExhausted: true,
      message: `搜索预算 ${ctx.searchBudget} 非法或过低（须为正整数）`,
    };
  }

  const blocked = new Set(ctx.blockedCells.map(p2Key));
  const water = new Set(ctx.waterCells.map(p2Key));
  const manualKeys = new Set(ctx.manualPorchCells.map((p) => `${p[0]},${p[1]},${p[2]}`));
  const blockedHits: Point2[] = [];
  const alternatives: PlacementCandidate[] = [];
  let totalChecked = 0;
  let searchExhausted = false;

  for (const rotation of [0, 90, 180, 270] as RotationDeg[]) {
    for (const entrance of master.entrances) {
      const off = transformEntranceOffset(entrance, master.footprint, rotation, false);
      const start: Point2 = [origin[0] + off[0], origin[2] + off[1]];
      if (blocked.has(p2Key(start)) || water.has(p2Key(start))) {
        blockedHits.push(start);
        continue;
      }
      for (const anchor of ctx.roadAnchors) {
        const remaining = ctx.searchBudget - totalChecked;
        if (remaining <= 0) {
          searchExhausted = true;
          break;
        }
        const search = findManhattanPath(start, anchor, blocked, water, remaining);
        totalChecked += search.checkedNodes;
        if (search.status === 'exhausted') {
          searchExhausted = true;
          break;
        }
        if (search.status === 'no_path') {
          blockedHits.push(start);
          continue;
        }
        const path = search.path;
        // Only shallow surface leveling at foundationMinY; preserve deep strata & manual porch cells.
        const earthworkWrites: Point3[] = [];
        const padY = Math.max(ctx.foundationMinY, origin[1] - 1);
        const padCell: Point3 = [start[0], padY, start[1]];
        if (!manualKeys.has(`${padCell[0]},${padCell[1]},${padCell[2]}`)) {
          earthworkWrites.push(padCell);
        }
        alternatives.push({
          id: `alt-r${rotation}-e${entrance[0]}x${entrance[1]}`,
          anchor: origin,
          rotation,
          mirrored: false,
          roadPath: path,
          earthworkWrites,
          reason: `朝向 ${rotation}°，入口 [${start.join(', ')}] 接至道路 [${anchor.join(', ')}]（${path.length - 1} 格，保留深层与手工门廊）`,
          score: path.length - 1 + earthworkWrites.length * 2,
        });
        break;
      }
      if (searchExhausted) break;
    }
    if (searchExhausted) break;
  }

  if (alternatives.length === 0) {
    if (searchExhausted) {
      return {
        ok: false,
        zeroWrite: true,
        code: 'search_budget_exceeded',
        alternatives: [],
        blockedCoords: blockedHits,
        checkedNodes: totalChecked,
        searchExhausted: true,
        message: `整次请求搜索预算耗尽（已检查 ${totalChecked}/${ctx.searchBudget} 个节点，未证明无路，零写入）`,
      };
    }
    return {
      ok: false,
      zeroWrite: true,
      code: 'all_entrances_blocked',
      alternatives: [],
      blockedCoords: blockedHits,
      checkedNodes: totalChecked,
      searchExhausted: false,
      message: `全部入口路径已确认受阻或无可达路线（已检查 ${totalChecked} 个节点，零写入）`,
    };
  }

  alternatives.sort((a, b) => a.score - b.score || a.id.localeCompare(b.id));
  return {
    ok: true,
    zeroWrite: false,
    alternatives: alternatives.slice(0, 3),
    blockedCoords: blockedHits,
    checkedNodes: totalChecked,
    searchExhausted,
    message: searchExhausted
      ? `已在预算内找到 ${Math.min(3, alternatives.length)} 个方案（搜索未穷尽，已检查 ${totalChecked}/${ctx.searchBudget}）`
      : `已生成 ${Math.min(3, alternatives.length)} 个可行方案（已检查 ${totalChecked} 个节点）`,
  };
}

export class PlacementReviewSession {
  private revision = 0;
  private applied: PlacementCandidate | null = null;
  private history: Array<PlacementCandidate | null> = [null];
  private cursor = 0;

  getRevision(): number {
    return this.revision;
  }

  getApplied(): PlacementCandidate | null {
    return this.applied;
  }

  commit(candidate: PlacementCandidate): void {
    this.applied = candidate;
    this.revision += 1;
    this.history = this.history.slice(0, this.cursor + 1);
    this.history.push(candidate);
    this.cursor += 1;
  }

  undo(): PlacementCandidate | null {
    if (this.cursor > 0) {
      this.cursor -= 1;
      this.applied = this.history[this.cursor]!;
      this.revision += 1;
    }
    return this.applied;
  }

  serialize(): string {
    return JSON.stringify({
      revision: this.revision,
      applied: this.applied,
      history: this.history,
      cursor: this.cursor,
    });
  }

  static restore(raw: string): PlacementReviewSession {
    const parsed = JSON.parse(raw) as {
      revision: number;
      applied: PlacementCandidate | null;
      history: Array<PlacementCandidate | null>;
      cursor: number;
    };
    const s = new PlacementReviewSession();
    s.revision = parsed.revision;
    s.applied = parsed.applied;
    s.history = parsed.history;
    s.cursor = parsed.cursor;
    return s;
  }
}
