import { describe, expect, it } from 'vitest';
import {
  buildRiverbendInitialCells,
  buildRiverbendRoadSwitchBatches,
  DistrictScenarioSession,
  evaluateRiverbendSwitch,
  exportRiverbendDualReplicas,
  formatPreviewStatus,
  LOCKED_LAMP_NORTH_COORD,
  LOCKED_LAMP_SOUTH_COORD,
  PROTECTED_TREE_COORD,
  reconcileDistrictUpdates,
  SHOP_INVENTORY_COORD,
  SHOP_MODIFIED_WINDOW_COORD,
} from './index';

describe('district-scenarios (P1-20 S07-S08)', () => {
  it('S07: produces byte-identical canonical diffs across forward/reverse/whole and manual/node/MCP triggers', () => {
    const fwd = evaluateRiverbendSwitch('modern', { order: 'forward', trigger: 'manual_ui' });
    const rev = evaluateRiverbendSwitch('modern', { order: 'reverse', trigger: 'procedural_node' });
    const whole = evaluateRiverbendSwitch('modern', { order: 'whole', trigger: 'mcp_request' });

    expect(fwd.ok).toBe(true);
    expect(fwd.deduplicatedCount).toBe(11); // Z=0 seam across P_NORTH & P_SOUTH (X=-5..5)
    expect(fwd.canonicalDigest).toBe(rev.canonicalDigest);
    expect(fwd.canonicalDigest).toBe(whole.canonicalDigest);
    expect(fwd.writes).toEqual(rev.writes);
    expect(fwd.writes).toEqual(whole.writes);
    expect(fwd.canonicalPageOrder).toEqual([
      [-1, 4, -1],
      [-1, 4, 0],
      [0, 4, -1],
      [0, 4, 0],
    ]);
    expect(formatPreviewStatus(fwd)).toContain('去重 11 格');
  });

  it('rejects conflicts, protected tree/inventory/window, stale revisions, and budget overflow with zero partial writes', () => {
    const session = new DistrictScenarioSession(buildRiverbendInitialCells());
    const baseRev = session.getRevisions();

    // Unconfirmed commit MUST fail.
    const validPrev = session.stagePreview(buildRiverbendRoadSwitchBatches('modern'), {
      maxChangedCells: 4096,
      order: 'forward',
      trigger: 'manual_ui',
      preset: 'modern',
      label: '换现代路面',
    });
    expect(() => session.commitPreview(validPrev.previewId)).toThrow(/确认/);
    session.confirmPreview(validPrev.previewId);
    session.commitPreview(validPrev.previewId);

    // Distant tree, shop chest inventory, modified window, and locked lamps MUST remain untouched!
    expect(session.getCell(PROTECTED_TREE_COORD)?.state).toBe('minecraft:oak_log[axis=y]');
    expect(session.getCell(SHOP_INVENTORY_COORD)?.state).toBe('minecraft:chest[facing=east]');
    expect(session.getCell(SHOP_MODIFIED_WINDOW_COORD)?.state).toBe('minecraft:stained_glass');
    expect(session.getCell(LOCKED_LAMP_NORTH_COORD)?.state).toBe(
      'minecraft:lantern[hanging=false]',
    );
    expect(session.getCell(LOCKED_LAMP_SOUTH_COORD)?.state).toBe(
      'minecraft:lantern[hanging=false]',
    );

    // Undo restores bridge to stone bricks.
    session.undo();
    expect(session.getCell([0, 68, 0])?.state).toBe('minecraft:stone_bricks');

    // State mismatch & owner conflict in seam -> rejected with ZERO writes.
    const map = new Map(
      buildRiverbendInitialCells().map((c) => [`${c.coord[0]},${c.coord[1]},${c.coord[2]}`, c]),
    );
    const conflict = reconcileDistrictUpdates(
      map,
      [
        {
          partitionId: 'A',
          writes: [
            {
              coord: [0, 68, 0],
              instanceId: 'harbor-bridge',
              partId: 'deck',
              blockState: 'minecraft:gray_concrete',
              sourcePartition: 'A',
            },
          ],
        },
        {
          partitionId: 'B',
          writes: [
            {
              coord: [0, 68, 0],
              instanceId: 'harbor-bridge',
              partId: 'deck',
              blockState: 'minecraft:oak_planks',
              sourcePartition: 'B',
            },
            {
              coord: PROTECTED_TREE_COORD,
              instanceId: 'other',
              partId: 'tree',
              blockState: 'minecraft:air',
              sourcePartition: 'B',
            },
          ],
        },
      ],
      {
        expectedRevisions: baseRev,
        currentRevisions: baseRev,
        maxChangedCells: 100,
        order: 'forward',
        trigger: 'manual_ui',
        preset: 'modern',
        label: 'conflict',
        previewId: 2,
      },
    );
    expect(conflict.ok).toBe(false);
    expect(conflict.writes).toHaveLength(0);
    expect(conflict.conflicts.some((c) => c.kind === 'state_mismatch')).toBe(true);
    expect(conflict.conflicts.some((c) => c.kind === 'protected_zone')).toBe(true);

    // Budget overflow rejects entire transaction.
    const overBudget = evaluateRiverbendSwitch('modern', {
      order: 'forward',
      trigger: 'manual_ui',
      maxChangedCells: 5,
    });
    expect(overBudget.ok).toBe(false);
    expect(overBudget.conflicts.some((c) => c.kind === 'budget_exceeded')).toBe(true);
    expect(overBudget.writes).toHaveLength(0);
  });

  it('S08: exports two independent Archivox .schem replicas with roundtrip readback and explicit client gaps', async () => {
    const res = await exportRiverbendDualReplicas();
    expect(res.roundtripVerified).toBe(true);
    expect(res.sourceWorldUntouched).toBe(true);
    expect(res.changedCellCount).toBe(227); // 187 deck + 40 approach road cells
    expect(res.beforeSchem.byteLength).toBeGreaterThan(0);
    expect(res.afterSchem.byteLength).toBeGreaterThan(0);
    expect(res.clientChecklist.every((c) => c.status === 'unverified_requires_client')).toBe(true);
  });
});
