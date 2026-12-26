// Shared fixtures for P1-19 S04-S06 bridge socket snapping, clearance, cables, and Tower Bridge comparison.
import smartBridgeContract from '../../../../contracts/smart-bridge.example.json' with { type: 'json' };
import type { BridgeSpec, SnapCandidate, VoxelBlock } from './types';

export const SMART_BRIDGE_SPEC: BridgeSpec = {
  assetId: smartBridgeContract.assetId,
  version: smartBridgeContract.version,
  north: {
    id: 'north',
    position: smartBridgeContract.deck.north as [number, number, number],
    outwardNormal: [0, 0, -1],
    landingY: 68,
    approachLength: smartBridgeContract.road.approach,
    leftSidewalk: smartBridgeContract.road.left,
    carriageway: smartBridgeContract.road.carriageway,
    rightSidewalk: smartBridgeContract.road.right,
    styleId: 'victorian_harbor',
  },
  south: {
    id: 'south',
    position: smartBridgeContract.deck.south as [number, number, number],
    outwardNormal: [0, 0, 1],
    landingY: 68,
    approachLength: smartBridgeContract.road.approach,
    leftSidewalk: smartBridgeContract.road.left,
    carriageway: smartBridgeContract.road.carriageway,
    rightSidewalk: smartBridgeContract.road.right,
    styleId: 'victorian_harbor',
  },
  waterY: smartBridgeContract.deck.waterY,
  minAirBelow: smartBridgeContract.deck.minAirBelow,
  requiredApproach: smartBridgeContract.road.approach,
  openingWidth: smartBridgeContract.road.opening,
  minCarriageway: smartBridgeContract.road.minCarriageway,
  maxElevationDelta: 2,
  towerLocked: true,
  volumes: {
    deckEditableBox: {
      min: smartBridgeContract.deck.min as [number, number, number],
      max: smartBridgeContract.deck.max as [number, number, number],
    },
    foundationApproachBoxes: [
      { min: [-6, 60, -16], max: [6, 68, -9] },
      { min: [-6, 60, 9], max: [6, 68, 16] },
    ],
  },
  reserved: [
    {
      id: 'north-tower-base',
      kind: 'tower',
      box: { min: [-6, 60, -8], max: [-4, 82, -6] },
      reason: '北侧锁定主塔塔座',
    },
    {
      id: 'south-pier',
      kind: 'pier',
      box: { min: [4, 58, 6], max: [6, 68, 8] },
      reason: '南侧主桥墩',
    },
  ],
};

export const VALID_SNAP_CANDIDATES: readonly SnapCandidate[] = [
  {
    id: 'north-road-main',
    endpoint: 'north',
    roadPosition: [0, 68, -9],
    roadOutwardNormal: [0, 0, 1],
    landingY: 68,
    groundKnown: true,
    score: 0.1,
  },
  {
    id: 'south-road-main',
    endpoint: 'south',
    roadPosition: [0, 68, 9],
    roadOutwardNormal: [0, 0, -1],
    landingY: 68,
    groundKnown: true,
    score: 0.1,
  },
];

export const AMBIGUOUS_SNAP_CANDIDATES: readonly SnapCandidate[] = [
  ...VALID_SNAP_CANDIDATES,
  {
    id: 'north-road-alt',
    endpoint: 'north',
    roadPosition: [0, 68, -10],
    roadOutwardNormal: [0, 0, 1],
    landingY: 68,
    groundKnown: true,
    score: 0.1,
  },
];

/**
 * Synthetic harbor bridge voxel snapshot containing 1 broken cable & 1 hanging suspender.
 */
export function buildSyntheticCableSample(): {
  blocks: VoxelBlock[];
  expectedCableLine: [number, number, number][];
  expectedSuspenders: [number, number, number][];
} {
  const blocks: VoxelBlock[] = [];
  for (let z = -8; z <= 8; z++) {
    for (let x = -5; x <= 5; x++) {
      blocks.push({ x, y: 68, z, state: 'minecraft:stone_bricks' });
      blocks.push({ x, y: 60, z, state: 'minecraft:water[level=0]' });
    }
  }
  const expectedCableLine: [number, number, number][] = [
    [-5, 75, -2],
    [-5, 75, -1],
    [-5, 75, 0], // deliberately missing -> broken_cable
    [-5, 75, 1],
    [-5, 75, 2],
  ];
  for (const [x, y, z] of expectedCableLine) {
    if (z === 0) continue;
    blocks.push({ x, y, z, state: 'minecraft:chain' });
  }
  // Hanging suspender at (-5, 71, 2): detached from deck (70 missing).
  blocks.push({ x: -5, y: 72, z: 2, state: 'minecraft:iron_bars' });
  blocks.push({ x: -5, y: 71, z: 2, state: 'minecraft:iron_bars' });
  const expectedSuspenders: [number, number, number][] = [[-5, 71, 2]];
  return { blocks, expectedCableLine, expectedSuspenders };
}
