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

function normalizeLogText(raw = '') {
  if (typeof raw !== 'string') return '';
  return raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function parseRunnerJsonLog(rawText, { expectedFormat, readback } = {}) {
  const normalized = normalizeLogText(rawText);
  const trimmed = normalized.trim();
  if (!trimmed) {
    return { kind: 'empty', placementLog: '', warning: null, rejectStatus: null, digestNote: null };
  }
  if (!trimmed.startsWith('{')) {
    return {
      kind: 'plain_text',
      placementLog: normalized,
      warning: null,
      rejectStatus: null,
      digestNote: null,
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      kind: 'invalid_json',
      placementLog: '',
      rejectStatus: 'unverified_source',
      warning: 'JSON 日志解析失败，拒绝从中猜测来源归属。',
      digestNote: null,
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      kind: 'invalid_runner',
      placementLog: '',
      rejectStatus: 'unverified_source',
      warning: 'JSON 日志不是有效的 runner 对象结构。',
      digestNote: null,
    };
  }

  const proc = parsed.process;
  if (
    parsed.ok !== true ||
    parsed.stage !== 'completed' ||
    !proc ||
    typeof proc !== 'object' ||
    Array.isArray(proc) ||
    proc.code !== 0 ||
    proc.timedOut === true ||
    proc.cancelled === true ||
    typeof proc.stdout !== 'string'
  ) {
    return {
      kind: 'incomplete_runner',
      placementLog: '',
      rejectStatus: 'unverified_source',
      warning: 'runner JSON 日志未完成、出错、超时、已取消或缺少 process.stdout。',
      digestNote: null,
    };
  }

  // Validate platform consistency across manifest, spec, and verification fields.
  const formats = [
    parsed.deterministicManifest?.format,
    parsed.deterministicSpec?.format,
    parsed.verification?.format,
  ].filter((v) => v !== undefined && v !== null);
  const uniqueFormats = [...new Set(formats)];
  if (uniqueFormats.length > 1) {
    return {
      kind: 'conflicting_platform',
      placementLog: '',
      rejectStatus: 'source_mismatch',
      warning: `runner JSON 日志内部平台字段矛盾：${uniqueFormats.join(', ')}。`,
      digestNote: null,
    };
  }
  if (uniqueFormats.length === 1 && expectedFormat && uniqueFormats[0] !== expectedFormat) {
    return {
      kind: 'platform_mismatch',
      placementLog: '',
      rejectStatus: 'source_mismatch',
      warning: `runner JSON 日志平台不匹配：预期 ${expectedFormat}，实际为 ${uniqueFormats[0]}。`,
      digestNote: null,
    };
  }

  // Validate digest consistency when readback metadata is available.
  const logOutputDigest =
    parsed.deterministicManifest?.outputDigest ?? parsed.verification?.outputDigest ?? null;
  const logFileSha256 = parsed.verification?.sha256 ?? null;
  let digestNote = null;
  if (readback) {
    if (expectedFormat === 'bedrock') {
      if (logFileSha256 && readback.fileSha256) {
        if (logFileSha256 !== readback.fileSha256) {
          return {
            kind: 'digest_mismatch',
            placementLog: '',
            rejectStatus: 'unverified_source',
            warning: '基岩 .mcworld 文件 SHA-256 与 runner 日志不一致，拒绝归属匹配。',
            digestNote: null,
          };
        }
        if (logOutputDigest && readback.outputDigest && logOutputDigest !== readback.outputDigest) {
          digestNote =
            '基岩归档文件 SHA-256 与日志一致；跨版本汇总 outputDigest 不同，不作为身份冲突。';
        }
      } else if (
        logOutputDigest &&
        readback.outputDigest &&
        logOutputDigest !== readback.outputDigest
      ) {
        return {
          kind: 'digest_mismatch',
          placementLog: '',
          rejectStatus: 'unverified_source',
          warning: '基岩日志缺少文件 SHA-256 且 outputDigest 与现读不一致，拒绝归属匹配。',
          digestNote: null,
        };
      }
    } else if (
      logOutputDigest &&
      readback.outputDigest &&
      logOutputDigest !== readback.outputDigest
    ) {
      return {
        kind: 'digest_mismatch',
        placementLog: '',
        rejectStatus: 'unverified_source',
        warning: 'Java 世界 outputDigest 与 runner 日志不一致，拒绝归属匹配。',
        digestNote: null,
      };
    }
  }

  return {
    kind: 'runner_json',
    placementLog: normalizeLogText(proc.stdout),
    warning: null,
    rejectStatus: null,
    digestNote,
  };
}

function evaluatePlatformEvidence({
  expectedSource,
  expectedFormat,
  readback,
  use3d,
  hasModel122,
  placementLog = '',
  verifiedComponents = {},
} = {}) {
  const parsedLog = parseRunnerJsonLog(placementLog, { expectedFormat, readback });
  const effectiveLog = parsedLog.placementLog;
  const assessment = assessTowerBridge({
    use3d,
    hasModel122,
    placementLog: effectiveLog,
    verifiedComponents,
  });
  const unverifiedComponents = assessment.components
    .filter((c) => c.status !== 'verified')
    .map((c) => c.component);
  const observedSource = parsedLog.rejectStatus ? null : assessment.placementSource;

  let status;
  let matchedExpected = false;
  let warning = null;
  if (use3d === false) {
    status = 'skipped_no_3d';
    warning = '已显式禁用 3D 模型，未还原塔桥地标。';
  } else if (parsedLog.rejectStatus) {
    status = parsedLog.rejectStatus;
    warning = parsedLog.warning;
  } else if (observedSource === expectedSource) {
    status = 'matched';
    matchedExpected = true;
    warning = parsedLog.digestNote;
  } else if (observedSource !== null) {
    status = 'source_mismatch';
    warning = `来源归属不匹配：预期 ${expectedSource}，实际证据为 ${observedSource}。`;
  } else if (parsedLog.kind === 'empty' && hasModel122 === undefined) {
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
      logFormat: parsedLog.kind,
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
    fileSha256: result.sha256 ?? null,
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
          expectedFormat: 'java',
          readback: options.javaReadback ?? null,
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
          expectedFormat: 'bedrock',
          readback: options.bedrockReadback ?? null,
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
