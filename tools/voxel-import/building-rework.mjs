// P1-16 <-> P1-15 Building Workbench integration helper.
// Converts low-confidence cells from a VoxelConversionReport into a bounded P1-15 v1
// building candidate and validates it with the merged tools/building/planner.mjs validator.
// Read-only: never modifies worlds, never auto-commits, never sets previewId.
import { BUILDING_CONTRACT_SCHEMA, validateBuildingCandidate } from '../building/planner.mjs';

/**
 * Plan a bounded P1-15 v1 rework candidate targeting ONLY unblocked low-confidence cells.
 * Protected zones (e.g., ground floor Y=64 or locked landmarks) are skipped and reported.
 */
export function planLowConfidenceRework(report, options = {}) {
  if (!report || report.schema !== 1 || !report.output || !report.materialReport) {
    throw new Error('无效的 P1-16 v1 转换报告（缺少 schema/output/materialReport）');
  }
  const replacementBlock = options.replacementBlock ?? { id: 'minecraft:stone_bricks' };
  const protectedZones = Array.isArray(options.protectedZones) ? options.protectedZones : [];
  const baseRevision = options.baseRevision ?? 0;
  const requestId = options.requestId ?? 'voxel-low-confidence-rework';

  const [ox, oy, oz] = report.output.offset ?? [0, 0, 0];
  const { width, height, length } = report.output.size;
  const selection = {
    min: [ox, oy, oz],
    max: [ox + width - 1, oy + height - 1, oz + length - 1],
  };

  const inProtected = ([x, y, z]) =>
    protectedZones.some(
      (box) =>
        x >= box.min[0] &&
        x <= box.max[0] &&
        y >= box.min[1] &&
        y <= box.max[1] &&
        z >= box.min[2] &&
        z <= box.max[2],
    );

  const cells = Array.isArray(report.materialReport.lowConfidenceCells)
    ? report.materialReport.lowConfidenceCells
    : [];
  const operations = [];
  const skippedProtected = [];

  for (const cell of cells) {
    const [lx, ly, lz] = cell.local;
    const world = [ox + lx, oy + ly, oz + lz];
    if (inProtected(world)) {
      skippedProtected.push({
        local: [lx, ly, lz],
        world,
        block: cell.block,
        deltaE: cell.deltaE,
        reason: '位于保护区内，跳过低置信返工候选',
      });
      continue;
    }
    operations.push({
      min: world,
      max: world,
      block: replacementBlock,
    });
  }

  const candidate = {
    schema: BUILDING_CONTRACT_SCHEMA,
    requestId,
    baseRevision,
    selection,
    operations,
  };

  const validation = validateBuildingCandidate(candidate, { protectedZones });
  return {
    ok: validation.ok,
    candidate,
    validation,
    lowConfidenceCount: cells.length,
    plannedCount: operations.length,
    skippedProtected,
    requiresKnownGround: Boolean(report.placementGuard?.requiresKnownGround),
    note: '仅生成受限 P1-15 v1 候选，须经 Rust 会话 preview/审批后才可提交。',
  };
}
