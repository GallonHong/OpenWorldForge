// Reuses tools/arnis/bridge-audit.mjs and tools/arnis/upstream.mjs directly
// to audit Java building entries vs Bedrock 3DMR 122 Tower Bridge profiles separately.
// Strictly read-only: NEVER mutates source worlds or marks unverified walkways as walkable.
import { auditTowerBridgeProfiles } from '../arnis/bridge-audit.mjs';
import {
  TOWER_BRIDGE_MODEL_REF,
  TOWER_BRIDGE_SPEC,
  assessTowerBridge,
} from '../arnis/upstream.mjs';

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

export function compareJavaAndBedrockTowerBridge(javaBlocks, bedrockBlocks) {
  const javaAudit = auditTowerBridgeProfiles(javaBlocks, { profile: 'java' });
  const bedrockAudit = auditTowerBridgeProfiles(bedrockBlocks, { profile: 'bedrock-122' });
  const javaAssess = assessTowerBridge({
    source: 'arnis-java-building',
    hasWalkways: javaAudit.axialProfile.westWalkway.solid > 0,
    hasPiers: true,
    hasSuspensionCables: true,
    clientVerified: false,
  });

  return {
    schema: 1,
    readOnly: true,
    referenceSpec: {
      axisDegrees: TOWER_BRIDGE_SPEC.referenceGeometry.axisDegrees,
      bedrockModelRef: TOWER_BRIDGE_MODEL_REF,
    },
    java: {
      profile: 'java',
      frame: javaAudit.frame,
      axialProfile: javaAudit.axialProfile,
      transverseSummary: javaAudit.transverseSummary,
      assessment: javaAssess,
      walkwayInteriorStatus: 'unknown_requires_client_walkthrough',
    },
    bedrock122: {
      profile: 'bedrock-122',
      frame: bedrockAudit.frame,
      axialProfile: bedrockAudit.axialProfile,
      transverseSummary: bedrockAudit.transverseSummary,
      walkwayRoofVsInteriorNote:
        '3DMR 122 固定层正上方存在方块，surfaceSamples 可能命中的是廊顶而非可通行内部通道；未完成实机行走前保持 unknown。',
      walkwayInteriorStatus: 'unknown_requires_client_walkthrough',
    },
    neverAutoMutateOriginal: true,
  };
}
