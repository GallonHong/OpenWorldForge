// Replayable Riverbend ("河湾镇") template for P1-20 S07-S08.
// Combines the shared harbor-bridge crossing 4 pages at X=0,Z=0, roadside shops with a
// hand-modified window & chest inventory, locked gas lamps, and distant protected tree [18,65,-18].
import smartBridgeContract from '../../../../contracts/smart-bridge.example.json' with { type: 'json' };
import { reconcileDistrictUpdates } from './reconcile';
import type {
  DistrictCellRecord,
  DistrictPreset,
  DistrictPreview,
  EvaluationOrder,
  PartitionBatch,
  TriggerSource,
  Vec3,
} from './types';

export const PROTECTED_TREE_COORD: Vec3 = smartBridgeContract.protectedTree as [
  number,
  number,
  number,
];
export const SHOP_INVENTORY_COORD: Vec3 = [-16, 65, -10];
export const SHOP_MODIFIED_WINDOW_COORD: Vec3 = [-16, 66, -9];
export const LOCKED_LAMP_NORTH_COORD: Vec3 = [-5, 69, -8];
export const LOCKED_LAMP_SOUTH_COORD: Vec3 = [5, 69, 8];

export function buildRiverbendInitialCells(): DistrictCellRecord[] {
  const cells: DistrictCellRecord[] = [];
  // Harbor bridge deck (X=-5..5, Y=68, Z=-8..8 = 187 cells across 4 pages at X=0, Z=0).
  for (let z = -8; z <= 8; z++) {
    for (let x = -5; x <= 5; x++) {
      cells.push({
        coord: [x, 68, z],
        state: 'minecraft:stone_bricks',
        owner: 'harbor-bridge',
      });
    }
  }
  // North & south approach roads.
  for (let z = -12; z <= -9; z++) {
    for (let x = -2; x <= 2; x++) {
      cells.push({ coord: [x, 68, z], state: 'minecraft:stone_bricks', owner: 'world:road' });
    }
  }
  for (let z = 9; z <= 12; z++) {
    for (let x = -2; x <= 2; x++) {
      cells.push({ coord: [x, 68, z], state: 'minecraft:stone_bricks', owner: 'world:road' });
    }
  }
  // Locked gas lamps on bridge.
  cells.push({
    coord: LOCKED_LAMP_NORTH_COORD,
    state: 'minecraft:lantern[hanging=false]',
    owner: 'harbor-bridge',
    protectedKind: 'locked_lamp',
  });
  cells.push({
    coord: LOCKED_LAMP_SOUTH_COORD,
    state: 'minecraft:lantern[hanging=false]',
    owner: 'harbor-bridge',
    protectedKind: 'locked_lamp',
  });
  // Roadside shop with chest inventory & hand-modified stained glass window.
  cells.push({
    coord: SHOP_INVENTORY_COORD,
    state: 'minecraft:chest[facing=east]',
    owner: 'shop-nw',
    protectedKind: 'inventory',
  });
  cells.push({
    coord: SHOP_MODIFIED_WINDOW_COORD,
    state: 'minecraft:stained_glass',
    owner: 'shop-nw',
    protectedKind: 'hand_edit_window',
  });
  // Distant hand-placed tree at [18, 65, -18].
  cells.push({
    coord: PROTECTED_TREE_COORD,
    state: 'minecraft:oak_log[axis=y]',
    owner: 'player:tree',
    protectedKind: 'tree',
  });
  return cells;
}

/**
 * Generate overlapping partition batches (P_NORTH covers Z<=0, P_SOUTH covers Z>=0).
 * Seam Z=0 is intentionally emitted by BOTH partitions with identical instanceId & state
 * so reconciliation proves duplicate bridges and lamps are eliminated cleanly.
 */
export function buildRiverbendRoadSwitchBatches(preset: DistrictPreset): PartitionBatch[] {
  const surface = preset === 'modern' ? 'minecraft:gray_concrete' : 'minecraft:stone_bricks';
  const northWrites = [];
  const southWrites = [];

  for (let z = -8; z <= 0; z++) {
    for (let x = -5; x <= 5; x++) {
      northWrites.push({
        coord: [x, 68, z] as Vec3,
        instanceId: 'harbor-bridge',
        partId: 'deck',
        blockState: surface,
        sourcePartition: 'P_NORTH',
      });
    }
  }
  for (let z = -12; z <= -9; z++) {
    for (let x = -2; x <= 2; x++) {
      northWrites.push({
        coord: [x, 68, z] as Vec3,
        instanceId: 'world:road',
        partId: 'approach_north',
        blockState: surface,
        sourcePartition: 'P_NORTH',
      });
    }
  }

  for (let z = 0; z <= 8; z++) {
    for (let x = -5; x <= 5; x++) {
      southWrites.push({
        coord: [x, 68, z] as Vec3,
        instanceId: 'harbor-bridge',
        partId: 'deck',
        blockState: surface,
        sourcePartition: 'P_SOUTH',
      });
    }
  }
  for (let z = 9; z <= 12; z++) {
    for (let x = -2; x <= 2; x++) {
      southWrites.push({
        coord: [x, 68, z] as Vec3,
        instanceId: 'world:road',
        partId: 'approach_south',
        blockState: surface,
        sourcePartition: 'P_SOUTH',
      });
    }
  }

  return [
    { partitionId: 'P_NORTH', writes: northWrites },
    { partitionId: 'P_SOUTH', writes: southWrites },
  ];
}

export function evaluateRiverbendSwitch(
  preset: DistrictPreset,
  options: { order: EvaluationOrder; trigger: TriggerSource; maxChangedCells?: number },
): DistrictPreview {
  const initial = buildRiverbendInitialCells();
  const map = new Map(initial.map((c) => [`${c.coord[0]},${c.coord[1]},${c.coord[2]}`, c]));
  const batches = buildRiverbendRoadSwitchBatches(preset);
  return reconcileDistrictUpdates(map, batches, {
    expectedRevisions: { projectRevision: 0, dependencyRevision: 1 },
    currentRevisions: { projectRevision: 0, dependencyRevision: 1 },
    maxChangedCells: options.maxChangedCells ?? 4096,
    order: options.order,
    trigger: options.trigger,
    preset,
    label: `河湾镇切换为「${preset === 'modern' ? '现代' : '维多利亚港区'}」`,
    previewId: 1,
  });
}
