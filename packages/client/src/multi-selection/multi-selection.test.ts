import { describe, expect, it } from 'vitest';
import {
  createStoneGateVoxels,
  listToolsForSelection,
  MultiSelectionSession,
  STONE_GATE_S01_EXPECTED,
} from './index';

describe('multi-selection (P1-21)', () => {
  it('reproduces stone-gate Z=0 sequence: 12 -> 14 -> 14 (dedup) -> 13 (hole), hole vs selected protection', () => {
    const voxels = createStoneGateVoxels();
    const session = new MultiSelectionSession(voxels);

    // 1. Initial non-air selection X=-4..2, Y=70..71, Z=0 -> 12 cells.
    const r1 = session.applyBox(
      'replace',
      STONE_GATE_S01_EXPECTED.initialBox.min,
      STONE_GATE_S01_EXPECTED.initialBox.max,
      true,
    );
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.snapshot.totalCells).toBe(12);
    expect(r1.snapshot.nonAirCells).toBe(12);
    expect(r1.snapshot.pageCount).toBe(2); // negative X page (-1,4,0) and zero page (0,4,0)

    // 2. Append X=3..4, Y=70 -> 14 cells; duplicate append stays 14.
    const r2 = session.applyBox('add', [3, 70, 0], [4, 70, 0], true);
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.snapshot.totalCells).toBe(14);
    const r2Dup = session.applyBox('add', [3, 70, 0], [4, 70, 0], true);
    expect(r2Dup.ok).toBe(true);
    if (!r2Dup.ok) return;
    expect(r2Dup.snapshot.totalCells).toBe(14);

    // 3. Subtract gold block [0, 70, 0] -> 13 cells with hole.
    const r3 = session.applyCell('subtract', [0, 70, 0]);
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    expect(r3.snapshot.totalCells).toBe(13);
    expect(r3.snapshot.hasHoles).toBe(true);

    // Tool gating disables single-box-only tools when holes exist.
    const tools = listToolsForSelection(r3.snapshot);
    expect(tools.find((t) => t.id === 'fill')?.status).toBe('supported');
    expect(tools.find((t) => t.id === 'array')?.status).toBe('disabled_holes');
    expect(tools.find((t) => t.id === 'mirror')?.status).toBe('disabled_holes');

    // 4. Protecting the hole [0, 70, 0] succeeds; protecting selected [1, 70, 0] rejects atomically.
    session.setProtectedCoords([[0, 70, 0]]);
    const holeCheck = session.checkCommit();
    expect(holeCheck.ok).toBe(true);
    expect(holeCheck.zeroWrite).toBe(false);

    session.setProtectedCoords([[1, 70, 0]]);
    const conflictCheck = session.checkCommit();
    expect(conflictCheck.ok).toBe(false);
    expect(conflictCheck.zeroWrite).toBe(true);
    expect(conflictCheck.code).toBe('protected_conflict');
    expect(conflictCheck.conflictCoords).toEqual([[1, 70, 0]]);

    // 5. Undo restores 14 -> 14 (dup) -> 12 -> 0 cleanly.
    expect(session.undo().totalCells).toBe(14);
    expect(session.undo().totalCells).toBe(14);
    expect(session.undo().totalCells).toBe(12);
    expect(session.undo().totalCells).toBe(0);
    expect(session.redo().totalCells).toBe(12);
  });

  it('handles reversed corners, negative page seams, over-budget rejection, Esc/blur cancel, and flight exclusion', () => {
    const voxels = createStoneGateVoxels();
    const session = new MultiSelectionSession(voxels);

    // Reversed corners spanning pages (-1,4,-1) and (0,4,0).
    const rev = session.applyBox('replace', [1, 70, 1], [-1, 70, -1], false);
    expect(rev.ok).toBe(true);
    if (!rev.ok) return;
    expect(rev.snapshot.totalCells).toBe(9);
    expect(rev.snapshot.pageCount).toBe(4);
    expect(rev.snapshot.pageMasks.map((p) => p.key)).toEqual([
      '-1,4,-1',
      '-1,4,0',
      '0,4,-1',
      '0,4,0',
    ]);

    // Over-budget box (> 65,536 cells) fails cleanly without changing selection.
    const huge = session.applyBox('add', [0, 0, 0], [100, 100, 100], false);
    expect(huge.ok).toBe(false);
    if (!huge.ok) expect(huge.code).toBe('over_budget');
    expect(session.snapshot().totalCells).toBe(9);

    // Single-gesture drag does not mutate committed selection until commit; Esc and blur cancel.
    expect(session.beginDrag([-2, 70, 0], 'add', false).ok).toBe(true);
    expect(session.updateDrag([2, 70, 0]).ok).toBe(true);
    expect(session.snapshot().dragActive).toBe(true);
    expect(session.snapshot().totalCells).toBe(9);
    session.cancelDrag('escape');
    expect(session.snapshot().dragActive).toBe(false);
    expect(session.snapshot().totalCells).toBe(9);

    session.beginDrag([-2, 70, 0], 'add', false);
    session.cancelDrag('blur');
    expect(session.snapshot().dragActive).toBe(false);

    // Flight mode blocks drag and cancels active drag.
    session.beginDrag([-2, 70, 0], 'add', false);
    session.setFlightActive(true);
    expect(session.snapshot().dragActive).toBe(false);
    const blocked = session.beginDrag([0, 70, 0], 'add', false);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe('flight_active');
  });
});
