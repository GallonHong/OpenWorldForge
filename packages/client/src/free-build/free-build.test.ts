import { describe, expect, it } from 'vitest';
import { FreeBuildSession, rotateMaterialY, verifyDualPlatformCabinExport } from './index';

describe('free-build (P1-24)', () => {
  it('deduplicates fast drag X=-2..2 into 5 cells, supports single undo, and blocks protected/blur/cancel/IME', () => {
    const session = new FreeBuildSession([[1, 64, 0]]);

    // Protected cell mid-stroke rejects atomically with zero writes.
    session.beginGesture('place');
    session.sampleHit([-2, 64, 0]);
    session.sampleHit([1, 64, 0]);
    const bad = session.commitGesture();
    expect(bad.ok).toBe(false);
    expect(bad.zeroWrite).toBe(true);
    expect(bad.code).toBe('protected_conflict');
    expect(session.getBlockCount()).toBe(0);

    // Clear protection, fast-drag X=-2..2 with duplicates -> exactly 5 net changes, single undo.
    session.setProtectedCoords([]);
    session.beginGesture('place');
    for (const x of [-2, -2, -1, 0, 0, 1, 2, 2]) {
      session.sampleHit([x, 64, 0]);
    }
    const ok = session.commitGesture();
    expect(ok.ok).toBe(true);
    expect(ok.netChanged).toBe(5);
    expect(session.getBlockCount()).toBe(5);
    expect(session.undo()).toBe(5);
    expect(session.getBlockCount()).toBe(0);

    // Blur and Esc cancel leave zero changes.
    session.beginGesture('place');
    session.sampleHit([0, 64, 0]);
    expect(session.cancelGesture('blur').zeroWrite).toBe(true);
    session.beginGesture('place');
    session.sampleHit([0, 64, 0]);
    expect(session.cancelGesture('escape').zeroWrite).toBe(true);
    expect(session.getBlockCount()).toBe(0);

    // Shift+1..3 reserved for camera slots; IME composing blocks gestures; rotate Y-axis.
    expect(session.selectSlot(1, { shiftKey: true })).toBe(false);
    session.setImeComposing(true);
    expect(session.beginGesture('place')).toBe(false);
    session.setImeComposing(false);
    const rotated = rotateMaterialY({
      id: 'minecraft:oak_stairs',
      properties: { facing: 'north' },
    });
    expect(rotated.properties?.facing).toBe('east');
  });

  it('exports & reads back cabin in BOTH real .schem and real .mcstructure, then places in a second project', async () => {
    const report = await verifyDualPlatformCabinExport();
    expect(report.ok).toBe(true);
    expect(report.schemBytes).toBeGreaterThan(0);
    expect(report.mcstructureBytes).toBeGreaterThan(0);
    expect(report.schemReadback.ok).toBe(true);
    expect(report.mcstructureReadback.ok).toBe(true);
    expect(report.schemReadback.doorwayIsAir).toBe(true);
    expect(report.mcstructureReadback.doorwayIsAir).toBe(true);
    expect(report.secondProjectPlacedCount).toBeGreaterThan(0);
  });
});
