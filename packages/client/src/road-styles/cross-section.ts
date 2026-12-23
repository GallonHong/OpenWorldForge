// Bridge approach & interior cross-section planner for P1-18 S04 (road portion).
// Enforces sidewalk preservation, centerline invariance, mirror swap, short-approach rejection,
// dual-end style conflict detection, and exact 16-block page coverage counts.
import type {
  BlockedEndDiagnostic,
  CrossSectionInput,
  CrossSectionPlanResult,
  CrossSectionSlice,
} from './types';

function countDeckCoverage(
  deckMin: readonly [number, number, number],
  deckMax: readonly [number, number, number],
): { cells: number; pages: number } {
  const dx = deckMax[0] - deckMin[0] + 1;
  const dy = deckMax[1] - deckMin[1] + 1;
  const dz = deckMax[2] - deckMin[2] + 1;
  const cells = Math.max(0, dx * dy * dz);
  const pages = new Set<string>();
  for (let x = deckMin[0]; x <= deckMax[0]; x++) {
    for (let y = deckMin[1]; y <= deckMax[1]; y++) {
      for (let z = deckMin[2]; z <= deckMax[2]; z++) {
        pages.add(`${Math.floor(x / 16)},${Math.floor(y / 16)},${Math.floor(z / 16)}`);
      }
    }
  }
  return { cells, pages: pages.size };
}

/**
 * Plan a symmetric or asymmetric road taper entering and exiting a fixed bridge opening.
 * Rejects short approaches or impossible openings with `zeroWrite: true` and exact endpoint deficits.
 */
export function planBridgeCrossSection(input: CrossSectionInput): CrossSectionPlanResult {
  const mirrored = Boolean(input.mirrored);
  const travelAxis = input.travelAxis ?? '+Z';
  const left = mirrored ? input.rightSidewalk : input.leftSidewalk;
  const right = mirrored ? input.leftSidewalk : input.rightSidewalk;
  const outerCarriageway = input.carriageway;
  const northStyle = input.northStyle ?? 'victorian_harbor';
  const southStyle = input.southStyle ?? northStyle;
  const conflictMode = input.conflictMode ?? 'transition';
  const deckMin = input.deckMin ?? [-5, 68, -8];
  const deckMax = input.deckMax ?? [5, 68, 8];
  const { cells: deckCells, pages: deckPages } = countDeckCoverage(deckMin, deckMax);

  const diagnostics: string[] = [];
  const blockedEnds: BlockedEndDiagnostic[] = [];

  // Preserve both sidewalks; NEVER eat one sidewalk to fit a narrow opening.
  const requiredMinSidewalk = Math.max(0, input.minSidewalk);
  const minPossibleLeft = Math.max(left, requiredMinSidewalk);
  const minPossibleRight = Math.max(right, requiredMinSidewalk);
  const interiorCarriageway = Math.min(
    outerCarriageway,
    input.openingWidth - minPossibleLeft - minPossibleRight,
  );
  const needsTaper = interiorCarriageway < outerCarriageway;

  if (interiorCarriageway < input.minCarriageway) {
    const deficit = input.minCarriageway - interiorCarriageway;
    diagnostics.push(
      `桥洞净宽 ${input.openingWidth} 格不足以同时保留左右人行道 (${minPossibleLeft}+${minPossibleRight}) 与最小车行道 (${input.minCarriageway})，差额 ${deficit} 格；禁止吞掉人行道或拆塔`,
    );
    blockedEnds.push(
      {
        end: 'north',
        required: minPossibleLeft + input.minCarriageway + minPossibleRight,
        available: input.openingWidth,
        deficit,
        reason: '桥洞净宽不足，无法在保留两侧人行道的前提下满足最小车行道',
        suggestedParams: ['openingWidth', 'minCarriageway'],
      },
      {
        end: 'south',
        required: minPossibleLeft + input.minCarriageway + minPossibleRight,
        available: input.openingWidth,
        deficit,
        reason: '桥洞净宽不足，无法在保留两侧人行道的前提下满足最小车行道',
        suggestedParams: ['openingWidth', 'minCarriageway'],
      },
    );
  }

  // Check available approach length at both ends when tapering is required.
  const nApproach = mirrored ? input.southApproach : input.northApproach;
  const sApproach = mirrored ? input.northApproach : input.southApproach;
  if (needsTaper) {
    if (nApproach < input.requiredApproach) {
      const deficit = input.requiredApproach - nApproach;
      blockedEnds.push({
        end: 'north',
        required: input.requiredApproach,
        available: nApproach,
        deficit,
        reason: `北端引道长度 ${nApproach} 格不足（需要 ${input.requiredApproach} 格，差额 ${deficit} 格）`,
        suggestedParams: ['northApproach', 'openingWidth', 'requiredApproach'],
      });
      diagnostics.push(`受阻端 north：需要引道 ${input.requiredApproach} 格，实际 ${nApproach} 格`);
    }
    if (sApproach < input.requiredApproach) {
      const deficit = input.requiredApproach - sApproach;
      blockedEnds.push({
        end: 'south',
        required: input.requiredApproach,
        available: sApproach,
        deficit,
        reason: `南端引道长度 ${sApproach} 格不足（需要 ${input.requiredApproach} 格，差额 ${deficit} 格）`,
        suggestedParams: ['southApproach', 'openingWidth', 'requiredApproach'],
      });
      diagnostics.push(`受阻端 south：需要引道 ${input.requiredApproach} 格，实际 ${sApproach} 格`);
    }
  }

  // Compute centerline invariance for symmetric & lateral offsets for asymmetric sidewalks.
  const totalOuter = left + outerCarriageway + right;
  const halfOuter = totalOuter / 2;
  const leftOffsetFromCenter = left - halfOuter;
  const rightOffsetFromCenter = halfOuter - right;
  // Carriageway midpoint shift relative to bridge center (0 when left === right).
  const carriagewayCenterOuter = left + outerCarriageway / 2 - halfOuter;
  const carriagewayCenterInner =
    left +
    Math.max(0, interiorCarriageway) / 2 -
    (left + Math.max(0, interiorCarriageway) + right) / 2;
  const centerlineShift = Number((carriagewayCenterInner - carriagewayCenterOuter).toFixed(4));

  const styleDetected = northStyle !== southStyle;
  const styleSummary = !styleDetected
    ? `两端风格一致：${northStyle}`
    : conflictMode === 'transition'
      ? `两端风格冲突（北 ${northStyle} / 南 ${southStyle}），当前采用中段渐变过渡`
      : conflictMode === 'follow_north'
        ? `两端风格冲突，显式跟随北端（${northStyle}）`
        : `两端风格冲突，显式跟随南端（${southStyle}）`;
  if (styleDetected) diagnostics.push(styleSummary);

  const ok = blockedEnds.length === 0;
  const resolvedInnerC = Math.max(0, interiorCarriageway);
  const slices: CrossSectionSlice[] = [];

  if (ok) {
    const zNorthStart = deckMin[2] - nApproach;
    const zSouthEnd = deckMax[2] + sApproach;
    for (let z = zNorthStart; z <= zSouthEnd; z++) {
      let zone: CrossSectionSlice['zone'] = 'deck';
      let cWidth = resolvedInnerC;
      let style: CrossSectionSlice['style'] = northStyle;
      if (z < deckMin[2]) {
        zone = 'north_approach';
        const dist = deckMin[2] - z; // 1 near bridge, nApproach far
        const t = nApproach > 1 ? (dist - 1) / (nApproach - 1) : 1;
        cWidth =
          dist >= input.requiredApproach
            ? outerCarriageway
            : Math.round(resolvedInnerC + (outerCarriageway - resolvedInnerC) * t);
        style = conflictMode === 'follow_south' ? southStyle : northStyle;
      } else if (z > deckMax[2]) {
        zone = 'south_approach';
        const dist = z - deckMax[2];
        const t = sApproach > 1 ? (dist - 1) / (sApproach - 1) : 1;
        cWidth =
          dist >= input.requiredApproach
            ? outerCarriageway
            : Math.round(resolvedInnerC + (outerCarriageway - resolvedInnerC) * t);
        style = conflictMode === 'follow_north' ? northStyle : southStyle;
      } else {
        style = !styleDetected
          ? northStyle
          : conflictMode === 'follow_north'
            ? northStyle
            : conflictMode === 'follow_south'
              ? southStyle
              : 'transition';
      }
      slices.push({
        z,
        zone,
        left,
        carriageway: cWidth,
        right,
        total: left + cWidth + right,
        style,
      });
    }
  }

  return {
    ok,
    zeroWrite: !ok,
    travelAxis,
    mirrored,
    outer: [left, outerCarriageway, right],
    interior: [left, resolvedInnerC, right],
    centerlineShift,
    leftOffsetFromCenter,
    rightOffsetFromCenter,
    deckCells,
    deckPages,
    styleConflict: {
      detected: styleDetected,
      northStyle,
      southStyle,
      mode: conflictMode,
      summary: styleSummary,
    },
    blockedEnds,
    slices,
    diagnostics,
  };
}
