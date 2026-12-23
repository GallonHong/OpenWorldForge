// Reuses tools/arnis/bridge-audit.mjs, tools/arnis/upstream.mjs, and tools/arnis/verify.mjs directly
// to audit Java building entries vs Bedrock 3DMR 122 Tower Bridge profiles separately.
// Strictly read-only: NEVER mutates source worlds or marks unverified walkways as walkable.
import { readFileSync } from 'node:fs';
import { auditTowerBridgeProfiles } from '../arnis/bridge-audit.mjs';
import {
  TOWER_BRIDGE_MODEL_REF,
  TOWER_BRIDGE_SPEC,
  assessTowerBridge,
} from '../arnis/upstream.mjs';
import { verifyOutputTarget } from '../arnis/verify.mjs';

function projectCoord(centerX, centerZ, axialM, lateralM, angleDeg) {
  const rad = (angleDeg * Math.PI) / 180;
  return [
    Math.round(centerX - axialM * Math.sin(rad) + lateralM * Math.cos(rad)),
    Math.round(centerZ + axialM * Math.cos(rad) + lateralM * Math.sin(rad)),
  ];
}

/**
 * Deterministic synthetic Tower Bridge profile fixture matching the P1-15 Windows report geometry:
 * - Java: deck Y=-52, walkway Y=-22, lateral offsets -8/+4
 * - Bedrock 3DMR 122: deck Y=-52, walkway Y=-17, lateral offsets -8/+6, roof cap above walkway
 */
export function buildSyntheticTowerBridgeFixture(profile = 'java') {
  const isBedrock = profile === 'bedrock-122';
  const centerX = 222;
  const centerZ = 224;
  const angleDeg = TOWER_BRIDGE_SPEC.referenceGeometry.axisDegrees;
  const walkwayY = isBedrock ? -17 : -22;
  const west = -8;
  const east = isBedrock ? 6 : 4;
  const blocks = [];

  for (let s = -22; s <= 22; s++) {
    const [dx, dz] = projectCoord(centerX, centerZ, s, 0, angleDeg);
    blocks.push([dx, -52, dz, 'minecraft:stone_bricks']);
    const [wx, wz] = projectCoord(centerX, centerZ, s, west, angleDeg);
    const [ex, ez] = projectCoord(centerX, centerZ, s, east, angleDeg);
    blocks.push([wx, walkwayY, wz, 'minecraft:stone_bricks']);
    blocks.push([ex, walkwayY, ez, 'minecraft:stone_bricks']);
    if (isBedrock) {
      // Simulate enclosed 3DMR 122 corridor roof blocks above walkwayY.
      blocks.push([wx, walkwayY + 1, wz, 'minecraft:iron_block']);
      blocks.push([ex, walkwayY + 1, ez, 'minecraft:iron_block']);
      blocks.push([wx, walkwayY + 3, wz, 'minecraft:gray_concrete']);
      blocks.push([ex, walkwayY + 3, ez, 'minecraft:gray_concrete']);
    }
  }
  for (let lat = -18; lat <= 18; lat++) {
    const [wx, wz] = projectCoord(centerX, centerZ, 6, lat, angleDeg);
    blocks.push([wx, -62, wz, 'minecraft:water']);
  }
  return blocks;
}

function evaluatePlatformEvidence({
  expectedSource,
  use3d,
  hasModel122,
  placementLog = '',
  verifiedComponents = {},
} = {}) {
  const assessment = assessTowerBridge({
    use3d,
    hasModel122,
    placementLog,
    verifiedComponents,
  });
  const unverifiedComponents = assessment.components
    .filter((c) => c.status !== 'verified')
    .map((c) => c.component);
  const observedSource = assessment.placementSource;

  let status;
  let matchedExpected = false;
  let warning = null;
  if (use3d === false) {
    status = 'skipped_no_3d';
    warning = '已显式禁用 3D 模型，未还原塔桥地标。';
  } else if (observedSource === expectedSource) {
    status = 'matched';
    matchedExpected = true;
  } else if (observedSource !== null) {
    status = 'source_mismatch';
    warning = `来源归属不匹配：预期 ${expectedSource}，实际证据为 ${observedSource}。`;
  } else if (!placementLog.trim() && hasModel122 === undefined) {
    status = 'missing_log';
    warning = '缺少 Arnis 放置日志证据，来源保持 unverified。';
  } else {
    status = 'unverified_source';
    warning = '现有日志未包含匹配的塔桥来源证据，来源保持 unverified。';
  }

  return {
    assessment,
    unverifiedComponents,
    effectiveLandmarkRestored: matchedExpected && assessment.landmarkRestored,
    attribution: {
      expectedSource,
      observedSource,
      status,
      matchedExpected,
      warning,
    },
  };
}

function normalizeVerifyBlocks(blocks = []) {
  return blocks.map((b) =>
    Array.isArray(b) ? b : [b.x, b.y, b.z, b.state ?? b.id ?? 'minecraft:air'],
  );
}

function summarizeReadback(result, format) {
  if (!result) return null;
  const rawBlocks = Array.isArray(result.collectedBlocks)
    ? result.collectedBlocks
    : Array.isArray(result.blocks)
      ? result.blocks
      : [];
  return {
    format,
    ok: Boolean(result.ok),
    blockCount: rawBlocks.length,
    outputDigest: result.outputDigest ?? null,
    canonicalDigest: result.canonicalDigest ?? null,
    semanticReadback: Boolean(result.evidence?.semantic_readback),
  };
}

export function compareJavaAndBedrockTowerBridge(javaBlocks, bedrockBlocks, options = {}) {
  const inputKind = options.inputKind ?? 'synthetic_fixture';
  const hasJava = Array.isArray(javaBlocks);
  const hasBedrock = Array.isArray(bedrockBlocks);

  const javaResult = hasJava
    ? (() => {
        const javaAudit = auditTowerBridgeProfiles(javaBlocks, {
          profile: 'java',
          ...(options.javaAuditOptions ?? {}),
        });
        const evidence = evaluatePlatformEvidence({
          expectedSource: options.javaExpectedSource ?? 'arnis_building_entry',
          use3d: options.javaUse3d,
          hasModel122: options.javaHasModel122,
          placementLog: options.javaLog ?? '',
          verifiedComponents: options.javaVerifiedComponents ?? {},
        });
        return {
          profile: 'java',
          frame: javaAudit.frame,
          axialProfile: javaAudit.axialProfile,
          transverseSummary: javaAudit.transverseSummary,
          assessment: evidence.assessment,
          attribution: evidence.attribution,
          unverifiedComponents: evidence.unverifiedComponents,
          effectiveLandmarkRestored: evidence.effectiveLandmarkRestored,
          walkwayInteriorStatus: 'unknown_requires_client_walkthrough',
          readback: options.javaReadback ?? null,
        };
      })()
    : null;

  const bedrockResult = hasBedrock
    ? (() => {
        const bedrockAudit = auditTowerBridgeProfiles(bedrockBlocks, {
          profile: 'bedrock-122',
          ...(options.bedrockAuditOptions ?? {}),
        });
        const evidence = evaluatePlatformEvidence({
          expectedSource: options.bedrockExpectedSource ?? '3dmr_122',
          use3d: options.bedrockUse3d,
          hasModel122: options.bedrockHasModel122,
          placementLog: options.bedrockLog ?? '',
          verifiedComponents: options.bedrockVerifiedComponents ?? {},
        });
        return {
          profile: 'bedrock-122',
          frame: bedrockAudit.frame,
          axialProfile: bedrockAudit.axialProfile,
          transverseSummary: bedrockAudit.transverseSummary,
          assessment: evidence.assessment,
          attribution: evidence.attribution,
          unverifiedComponents: evidence.unverifiedComponents,
          effectiveLandmarkRestored: evidence.effectiveLandmarkRestored,
          walkwayRoofVsInteriorNote:
            '3DMR 122 固定层正上方存在方块，surfaceSamples 可能命中的是廊顶而非可通行内部通道；未完成实机行走前保持 unknown。',
          walkwayInteriorStatus: 'unknown_requires_client_walkthrough',
          readback: options.bedrockReadback ?? null,
        };
      })()
    : null;

  return {
    schema: 2,
    inputKind,
    readOnly: true,
    referenceSpec: {
      axisDegrees: TOWER_BRIDGE_SPEC.referenceGeometry.axisDegrees,
      bedrockModelRef: TOWER_BRIDGE_MODEL_REF,
    },
    java: javaResult,
    bedrock122: bedrockResult,
    neverAutoMutateOriginal: true,
  };
}

/**
 * Read-only verification against real Java world directories and/or Bedrock `.mcworld` archives.
 * Reuses `tools/arnis/verify.mjs` (`verifyOutputTarget`) without modifying source files.
 */
export async function compareTowerBridgeTargets(options = {}) {
  const { javaDir, bedrockMcworld } = options;
  if (!javaDir && !bedrockMcworld) {
    throw new Error('至少需要提供 --java-dir 或 --bedrock-mcworld 之一。');
  }

  const javaLog =
    options.javaLog ?? (options.javaLogPath ? readFileSync(options.javaLogPath, 'utf8') : '');
  const bedrockLog =
    options.bedrockLog ??
    (options.bedrockLogPath ? readFileSync(options.bedrockLogPath, 'utf8') : '');

  let javaBlocks = null;
  let javaReadback = null;
  if (javaDir) {
    const verified = await verifyOutputTarget(javaDir, 'java', {
      cliStarted: true,
      collectBlocks: true,
    });
    if (!verified.ok) {
      throw new Error(`Java 世界只读校验失败：${verified.error ?? '未知错误'}`);
    }
    javaBlocks = normalizeVerifyBlocks(verified.collectedBlocks ?? verified.blocks);
    javaReadback = summarizeReadback(verified, 'java');
  }

  let bedrockBlocks = null;
  let bedrockReadback = null;
  if (bedrockMcworld) {
    const verified = await verifyOutputTarget(bedrockMcworld, 'bedrock', {
      cliStarted: true,
      collectBlocks: true,
    });
    if (!verified.ok) {
      throw new Error(`基岩 .mcworld 只读校验失败：${verified.error ?? '未知错误'}`);
    }
    bedrockBlocks = normalizeVerifyBlocks(verified.blocks);
    bedrockReadback = summarizeReadback(verified, 'bedrock');
  }

  return compareJavaAndBedrockTowerBridge(javaBlocks, bedrockBlocks, {
    inputKind: 'measured_world',
    javaLog,
    bedrockLog,
    javaUse3d: options.javaUse3d,
    bedrockUse3d: options.bedrockUse3d,
    javaHasModel122: options.javaHasModel122,
    bedrockHasModel122: options.bedrockHasModel122,
    javaVerifiedComponents: options.javaVerifiedComponents,
    bedrockVerifiedComponents: options.bedrockVerifiedComponents,
    javaReadback,
    bedrockReadback,
  });
}
