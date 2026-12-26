// Dual-end socket mirroring, snap candidate evaluation, clearance & volume separation (S04-S05).
import type {
  Box3,
  BridgeEndpoint,
  BridgeSpec,
  DualEndTransitionMode,
  SnapCandidate,
  SnapEvaluationResult,
  SnapIssue,
  SnapRejectionCode,
} from './types';

function boxesOverlapXZ(a: Box3, b: Box3): boolean {
  return (
    a.min[0] <= b.max[0] && a.max[0] >= b.min[0] && a.min[2] <= b.max[2] && a.max[2] >= b.min[2]
  );
}

function manhattan(a: readonly [number, number, number], b: readonly [number, number, number]) {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}

/**
 * Mirror an asymmetric bridge along X (swap left/right sidewalks) or Z (flip north/south ends).
 */
export function mirrorBridgeSockets(spec: BridgeSpec, axis: 'x' | 'z' = 'x'): BridgeSpec {
  if (axis === 'x') {
    return {
      ...spec,
      mirrored: !spec.mirrored,
      north: {
        ...spec.north,
        position: [-spec.north.position[0], spec.north.position[1], spec.north.position[2]],
        leftSidewalk: spec.north.rightSidewalk,
        rightSidewalk: spec.north.leftSidewalk,
      },
      south: {
        ...spec.south,
        position: [-spec.south.position[0], spec.south.position[1], spec.south.position[2]],
        leftSidewalk: spec.south.rightSidewalk,
        rightSidewalk: spec.south.leftSidewalk,
      },
    };
  }
  return {
    ...spec,
    mirrored: !spec.mirrored,
    north: {
      ...spec.south,
      id: 'north',
      outwardNormal: [
        -spec.south.outwardNormal[0],
        -spec.south.outwardNormal[1],
        -spec.south.outwardNormal[2],
      ],
    },
    south: {
      ...spec.north,
      id: 'south',
      outwardNormal: [
        -spec.north.outwardNormal[0],
        -spec.north.outwardNormal[1],
        -spec.north.outwardNormal[2],
      ],
    },
  };
}

export interface SnapWorldContext {
  readonly underBridgeWaterbedKnown: boolean;
  readonly observedMinAirClearance: number | null;
  readonly transitionMode?: DualEndTransitionMode;
  readonly rawSeamLampCount?: number;
  readonly candidateFillsUnderBridge?: boolean;
}

/**
 * Evaluate snap candidates for both bridge endpoints and enforce hard S04/S05 invariants.
 * NEVER auto-picks among tied candidates, NEVER treats unknown waterbed as solid ground,
 * and NEVER allows landward approach roadbeds to fill beneath the bridge deck.
 */
export function evaluateBridgeSnap(
  spec: BridgeSpec,
  candidates: readonly SnapCandidate[],
  ctx: SnapWorldContext,
): SnapEvaluationResult {
  const issues: SnapIssue[] = [];
  const chosen: Partial<Record<BridgeEndpoint, SnapCandidate>> = {};
  const transitionMode = ctx.transitionMode ?? 'transition';

  // Enforce strict separation between deck editable box and under-bridge water zone.
  if (
    ctx.candidateFillsUnderBridge ||
    spec.volumes.foundationApproachBoxes.some((b) =>
      boxesOverlapXZ(b, spec.volumes.deckEditableBox),
    )
  ) {
    issues.push({
      code: 'under_bridge_fill_forbidden',
      endpoint: 'span',
      message: '桥下严禁生成路床填土；桥面可改体积与引道地基体积必须严格分离',
    });
  }

  // Unknown waterbed must never be treated as solid foundation.
  if (!ctx.underBridgeWaterbedKnown) {
    issues.push({
      code: 'unknown_ground',
      endpoint: 'span',
      message: '桥下水底/水面数据未知，禁止按实心地面处理并拒绝受影响修改',
    });
  }

  // Under-bridge air clearance check (minimum 7 blocks above waterY = 60).
  if (ctx.observedMinAirClearance === null) {
    issues.push({
      code: 'unknown_ground',
      endpoint: 'span',
      message: '缺少桥下净空采样证据，报告未知并拒绝自动修改',
    });
  } else if (ctx.observedMinAirClearance < spec.minAirBelow) {
    issues.push({
      code: 'insufficient_clearance',
      endpoint: 'span',
      message: `桥下净空仅 ${ctx.observedMinAirClearance} 格，低于要求 ${spec.minAirBelow} 格`,
      details: { observed: ctx.observedMinAirClearance, required: spec.minAirBelow },
    });
  }

  for (const end of ['north', 'south'] as const) {
    const sock = spec[end];
    const outerWidth = sock.leftSidewalk + sock.carriageway + sock.rightSidewalk;
    const needsWidening = outerWidth - sock.leftSidewalk - sock.rightSidewalk > spec.openingWidth;

    if (sock.approachLength < spec.requiredApproach) {
      if (spec.towerLocked) {
        issues.push({
          code: 'locked_tower_conflict',
          endpoint: end,
          message: `${end === 'north' ? '北' : '南'}端引道 ${sock.approachLength} 格不足且塔座已锁定，禁止自动拉宽塔体`,
          details: { available: sock.approachLength, required: spec.requiredApproach },
        });
      } else {
        issues.push({
          code: 'insufficient_approach',
          endpoint: end,
          message: `${end === 'north' ? '北' : '南'}端引道长度 ${sock.approachLength} 格不足（需要 ${spec.requiredApproach} 格）`,
          details: { available: sock.approachLength, required: spec.requiredApproach },
        });
      }
    } else if (needsWidening && spec.towerLocked) {
      issues.push({
        code: 'locked_tower_conflict',
        endpoint: end,
        message: `${end === 'north' ? '北' : '南'}端桥塔已锁定，无法自动扩大桥洞`,
      });
    }

    const matches = candidates.filter((c) => c.endpoint === end);
    if (matches.length === 0) {
      issues.push({
        code: 'no_candidate',
        endpoint: end,
        message: `${end === 'north' ? '北' : '南'}端未找到可吸附的道路候选`,
      });
      continue;
    }

    // Rank by explicit score ascending (lower = better), then distance.
    const ranked = [...matches].sort(
      (a, b) =>
        a.score - b.score ||
        manhattan(a.roadPosition, sock.position) - manhattan(b.roadPosition, sock.position),
    );
    const best = ranked[0]!;
    const second = ranked[1];
    if (second && Math.abs(second.score - best.score) < 1e-6) {
      issues.push({
        code: 'ambiguous_candidates',
        endpoint: end,
        message: `${end === 'north' ? '北' : '南'}端存在多个等价吸附候选（${best.id}、${second.id}），请人工选择`,
        details: { candidates: [best.id, second.id] },
      });
      continue;
    }

    if (!best.groundKnown) {
      issues.push({
        code: 'unknown_ground',
        endpoint: end,
        message: `${end === 'north' ? '北' : '南'}端落脚面 (${best.roadPosition.join(',')}) 为未知列，拒绝自动吸附`,
      });
      continue;
    }

    const deltaY = Math.abs(best.landingY - sock.landingY);
    if (deltaY > spec.maxElevationDelta) {
      issues.push({
        code: 'elevation_exceeded',
        endpoint: end,
        message: `${end === 'north' ? '北' : '南'}端高差 ${deltaY} 格超过上限 ${spec.maxElevationDelta} 格`,
        details: { deltaY, maxElevationDelta: spec.maxElevationDelta },
      });
      continue;
    }

    chosen[end] = best;
  }

  const primaryStatus: SnapRejectionCode = issues[0]?.code ?? 'ok';
  // Seam lamp deduplication: at most half (minimum 0) of overlapping seam lamps kept.
  const deduplicatedLamps =
    ctx.rawSeamLampCount && ctx.rawSeamLampCount > 0 ? Math.floor(ctx.rawSeamLampCount / 2) : 0;

  return {
    ok: issues.length === 0,
    zeroWrite: issues.length > 0,
    primaryStatus,
    chosen,
    transitionMode,
    deduplicatedLamps,
    issues,
  };
}
