// Bridge approach & interior cross-section planner for P1-18 S04 (road portion).
// Matches `crates/world/src/roads.rs` (`Transition::fit` / `Transition::at`) cell-for-cell:
// symmetric per-block narrowing/widening, explicit half-block parity rejection, exact run length,
// mirror swap, short-approach rejection, dual-end style conflict detection, and page coverage.
import type {
  BlockedEndDiagnostic,
  CrossSectionErrorCode,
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
 * Evaluate the discrete carriageway width at `distance` blocks outward from a bridge socket.
 * Matches Rust `Transition::at(distance)` exactly (`distance === 0` is the bridge interior).
 */
export function carriagewayAtDistance(
  distance: number,
  outerCarriageway: number,
  innerCarriageway: number,
  effectiveRun: number,
): number {
  if (effectiveRun === 0 || distance >= effectiveRun) {
    return outerCarriageway;
  }
  const steps = Math.floor((outerCarriageway - innerCarriageway) / 2);
  const recovered = Math.floor((steps * distance + Math.floor(effectiveRun / 2)) / effectiveRun);
  return innerCarriageway + 2 * recovered;
}

/**
 * Plan a symmetric per-block road taper entering and exiting a fixed bridge opening.
 * Rejects invalid profiles, insufficient openings, odd parity shifts (`half_block_shift`),
 * and short approaches with `zeroWrite: true`, explicit endpoint diagnostics, and suggested fixes.
 */
export function planBridgeCrossSection(input: CrossSectionInput): CrossSectionPlanResult {
  const mirrored = Boolean(input.mirrored);
  const travelAxis = input.travelAxis ?? '+Z';
  const left = mirrored ? input.rightSidewalk : input.leftSidewalk;
  const right = mirrored ? input.leftSidewalk : input.rightSidewalk;
  const outerCarriageway = input.carriageway;
  const nApproach = mirrored ? input.southApproach : input.northApproach;
  const sApproach = mirrored ? input.northApproach : input.southApproach;
  const northStyle = input.northStyle ?? 'victorian_harbor';
  const southStyle = input.southStyle ?? northStyle;
  const conflictMode = input.conflictMode ?? 'transition';
  const deckMin = input.deckMin ?? [-5, 68, -8];
  const deckMax = input.deckMax ?? [5, 68, 8];
  const { cells: deckCells, pages: deckPages } = countDeckCoverage(deckMin, deckMax);

  const diagnostics: string[] = [];
  const blockedEnds: BlockedEndDiagnostic[] = [];
  let errorCode: CrossSectionErrorCode | undefined;

  const totalOuter = left + outerCarriageway + right;
  const halfOuter = totalOuter / 2;
  const leftOffsetFromCenter = left - halfOuter;
  const rightOffsetFromCenter = halfOuter - right;

  const requiredMinSidewalk = Math.max(0, input.minSidewalk);
  const requiredOpening = left + right + input.minCarriageway;
  let difference = 0;
  let interiorCarriageway = outerCarriageway;
  let effectiveRun = 0;
  let centerlineShift = 0;

  if (
    input.minCarriageway <= 0 ||
    outerCarriageway < input.minCarriageway ||
    left < 0 ||
    right < 0 ||
    left < requiredMinSidewalk ||
    right < requiredMinSidewalk
  ) {
    errorCode = 'invalid_profile';
    const fix = `确保最小车行道 >= 1、外侧车行道 >= 最小车行道，且左右步道均 >= ${requiredMinSidewalk} 格`;
    diagnostics.push(`断面参数无效：${fix}`);
    blockedEnds.push(
      {
        end: 'north',
        required: Math.max(input.minCarriageway, requiredMinSidewalk),
        available: Math.min(outerCarriageway, left, right),
        deficit: 1,
        reason: '道路外侧断面或最小步道/车行道参数无效',
        suggestedParams: ['leftSidewalk', 'carriageway', 'rightSidewalk', 'minCarriageway'],
        suggestedFix: fix,
      },
      {
        end: 'south',
        required: Math.max(input.minCarriageway, requiredMinSidewalk),
        available: Math.min(outerCarriageway, left, right),
        deficit: 1,
        reason: '道路外侧断面或最小步道/车行道参数无效',
        suggestedParams: ['leftSidewalk', 'carriageway', 'rightSidewalk', 'minCarriageway'],
        suggestedFix: fix,
      },
    );
  } else if (input.openingWidth < requiredOpening) {
    errorCode = 'insufficient_width';
    const deficit = requiredOpening - input.openingWidth;
    const fix = `将桥洞净宽至少增至 ${requiredOpening} 格（当前 ${input.openingWidth} 格，差 ${deficit} 格）`;
    diagnostics.push(
      `桥洞净宽 ${input.openingWidth} 格不足以同时保留左右人行道 (${left}+${right}) 与最小车行道 (${input.minCarriageway})，差额 ${deficit} 格；禁止吞掉人行道或拆塔`,
    );
    blockedEnds.push(
      {
        end: 'north',
        required: requiredOpening,
        available: input.openingWidth,
        deficit,
        reason: '桥洞净宽不足，无法在保留两侧人行道的前提下满足最小车行道',
        suggestedParams: ['openingWidth', 'minCarriageway'],
        suggestedFix: fix,
      },
      {
        end: 'south',
        required: requiredOpening,
        available: input.openingWidth,
        deficit,
        reason: '桥洞净宽不足，无法在保留两侧人行道的前提下满足最小车行道',
        suggestedParams: ['openingWidth', 'minCarriageway'],
        suggestedFix: fix,
      },
    );
    interiorCarriageway = Math.max(0, input.openingWidth - left - right);
  } else {
    difference = Math.max(0, totalOuter - input.openingWidth);
    if (difference % 2 !== 0) {
      errorCode = 'half_block_shift';
      centerlineShift = 0.5;
      const lowerEven = Math.max(requiredOpening, input.openingWidth - 1);
      const upperEven = input.openingWidth + 1;
      const fix =
        lowerEven === input.openingWidth - 1
          ? `将桥洞净宽调整为 ${lowerEven} 或 ${upperEven} 格以保持左右逐格对称`
          : `将桥洞净宽调整为 ${upperEven} 格以保持左右逐格对称`;
      diagnostics.push(
        `外宽 ${totalOuter} 与桥洞净宽 ${input.openingWidth} 的差值为奇数 (${difference})，无法在整格网格上对称居中（HalfBlockShift）；${fix}`,
      );
      blockedEnds.push(
        {
          end: 'north',
          required: upperEven,
          available: input.openingWidth,
          deficit: 1,
          reason: `外宽 ${totalOuter} 与桥洞 ${input.openingWidth} 奇偶差导致半格偏移（HalfBlockShift），拒绝单侧吞格`,
          suggestedParams: ['openingWidth', 'carriageway'],
          suggestedFix: fix,
        },
        {
          end: 'south',
          required: upperEven,
          available: input.openingWidth,
          deficit: 1,
          reason: `外宽 ${totalOuter} 与桥洞 ${input.openingWidth} 奇偶差导致半格偏移（HalfBlockShift），拒绝单侧吞格`,
          suggestedParams: ['openingWidth', 'carriageway'],
          suggestedFix: fix,
        },
      );
      interiorCarriageway = outerCarriageway - difference;
    } else {
      interiorCarriageway = outerCarriageway - difference;
      effectiveRun = difference === 0 ? 0 : Math.max(input.requiredApproach, difference / 2);

      if (effectiveRun > 0) {
        if (nApproach < effectiveRun) {
          errorCode = 'short_approach';
          const deficit = effectiveRun - nApproach;
          const fix = `将北端引道至少增至 ${effectiveRun} 格（当前 ${nApproach} 格，差 ${deficit} 格）`;
          blockedEnds.push({
            end: 'north',
            required: effectiveRun,
            available: nApproach,
            deficit,
            reason: `北端引道长度 ${nApproach} 格不足（需要 ${effectiveRun} 格，差额 ${deficit} 格）`,
            suggestedParams: ['northApproach', 'openingWidth', 'requiredApproach'],
            suggestedFix: fix,
          });
          diagnostics.push(`受阻端 north：${fix}`);
        }
        if (sApproach < effectiveRun) {
          errorCode = 'short_approach';
          const deficit = effectiveRun - sApproach;
          const fix = `将南端引道至少增至 ${effectiveRun} 格（当前 ${sApproach} 格，差 ${deficit} 格）`;
          blockedEnds.push({
            end: 'south',
            required: effectiveRun,
            available: sApproach,
            deficit,
            reason: `南端引道长度 ${sApproach} 格不足（需要 ${effectiveRun} 格，差额 ${deficit} 格）`,
            suggestedParams: ['southApproach', 'openingWidth', 'requiredApproach'],
            suggestedFix: fix,
          });
          diagnostics.push(`受阻端 south：${fix}`);
        }
      }
    }
  }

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
        cWidth = carriagewayAtDistance(dist, outerCarriageway, resolvedInnerC, effectiveRun);
        style = conflictMode === 'follow_south' ? southStyle : northStyle;
      } else if (z > deckMax[2]) {
        zone = 'south_approach';
        const dist = z - deckMax[2];
        cWidth = carriagewayAtDistance(dist, outerCarriageway, resolvedInnerC, effectiveRun);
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
    ...(errorCode ? { errorCode } : {}),
    effectiveRun,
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
