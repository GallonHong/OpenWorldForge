// Offline verifier for P1-21 multi-selection stone-gate S01 contract.
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(id, ctx, next) {
    if (id.startsWith('.') && ctx.parentURL?.startsWith('file:')) {
      for (const suffix of ['.ts', '/index.ts']) {
        const url = new URL(id + suffix, ctx.parentURL);
        if (existsSync(url)) return next(url.href, ctx);
      }
    }
    return next(id, ctx);
  },
});

const {
  createStoneGateVoxels,
  listToolsForSelection,
  MultiSelectionSession,
  STONE_GATE_S01_EXPECTED,
} = await import('../../packages/client/src/multi-selection/index.ts');

export function verifyMultiSelectionContract() {
  const session = new MultiSelectionSession(createStoneGateVoxels());
  const r1 = session.applyBox(
    'replace',
    STONE_GATE_S01_EXPECTED.initialBox.min,
    STONE_GATE_S01_EXPECTED.initialBox.max,
    true,
  );
  const r2 = session.applyBox('add', [3, 70, 0], [4, 70, 0], true);
  const r2Dup = session.applyBox('add', [3, 70, 0], [4, 70, 0], true);
  const r3 = session.applyCell('subtract', [0, 70, 0]);

  session.setProtectedCoords([[0, 70, 0]]);
  const holeAllowed = session.checkCommit();
  session.setProtectedCoords([[1, 70, 0]]);
  const selectedRejected = session.checkCommit();

  const tools = r3.ok ? listToolsForSelection(r3.snapshot) : [];
  const undoTo14 = session.undo().totalCells;
  const undoTo14Dup = session.undo().totalCells;
  const undoTo12 = session.undo().totalCells;
  const undoTo0 = session.undo().totalCells;

  return {
    ok:
      r1.ok &&
      r1.snapshot.totalCells === 12 &&
      r2.ok &&
      r2.snapshot.totalCells === 14 &&
      r2Dup.ok &&
      r2Dup.snapshot.totalCells === 14 &&
      r3.ok &&
      r3.snapshot.totalCells === 13 &&
      r3.snapshot.hasHoles &&
      holeAllowed.ok &&
      !selectedRejected.ok &&
      selectedRejected.zeroWrite &&
      tools.find((t) => t.id === 'array')?.status === 'disabled_holes' &&
      undoTo14 === 14 &&
      undoTo14Dup === 14 &&
      undoTo12 === 12 &&
      undoTo0 === 0,
    counts: {
      initial: r1.ok ? r1.snapshot.totalCells : null,
      afterAppend: r2.ok ? r2.snapshot.totalCells : null,
      afterDuplicate: r2Dup.ok ? r2Dup.snapshot.totalCells : null,
      afterSubtractGold: r3.ok ? r3.snapshot.totalCells : null,
    },
    pagesAfterInitial: r1.ok ? r1.snapshot.pageMasks.map((p) => p.key) : [],
    holeProtectionCheck: holeAllowed,
    selectedProtectionCheck: selectedRejected,
    undoSequence: [undoTo14, undoTo14Dup, undoTo12, undoTo0],
  };
}
