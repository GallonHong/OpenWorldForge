import { describe, expect, it } from 'vitest';
import {
  EmptyProjectSession,
  pickPlacementTarget,
  PROJECT_TEMPLATES,
  validateProjectCreate,
} from './index';

describe('project-templates (P1-23)', () => {
  const intent = {
    displayName: '河湾空白工程',
    templateId: 'blank_world' as const,
    platform: 'java' as const,
    version: '1.20.1',
    origin: [-16, 60, -16] as const,
    size: [32, 16, 32] as const,
    planeY: 64,
    surfaceBlock: null,
  };

  it('validates 32x16x32 bounds [-16,60,-16]..[15,75,15], duplicate names, and budget', () => {
    expect(Object.keys(PROJECT_TEMPLATES)).toEqual([
      'blank_world',
      'superflat',
      'building_workbench',
    ]);
    const ok = validateProjectCreate(intent);
    expect(ok.ok).toBe(true);
    expect(ok.writableBounds).toEqual({ min: [-16, 60, -16], max: [15, 75, 15] });
    expect(ok.estimatedCells).toBe(16384);
    expect(ok.estimatedPages).toBe(8); // Y=60..75 spans page 3 and 4 (2×2×2)

    const dup = validateProjectCreate(intent, new Set(['河湾空白工程']));
    expect(dup.ok).toBe(false);
    expect(dup.issues.join(' ')).toContain('同名');
  });

  it('reopens empty project, places first block, removes last block, reopens again, and supports legacy archives', () => {
    const session = EmptyProjectSession.createBlank(intent);
    expect(session.getBlockCount()).toBe(0);
    expect(session.getWorkplaneMeta().ephemeral).toBe(true);

    // Save empty project & reopen -> still 0 blocks, helper grid excluded.
    const savedEmpty = JSON.stringify(session.saveArchive());
    const reopenedEmpty = EmptyProjectSession.reopen(savedEmpty);
    expect(reopenedEmpty.getBlockCount()).toBe(0);
    expect(reopenedEmpty.getBounds().max).toEqual([15, 75, 15]);

    // Place max corner [15, 75, 15] OK; 1 block outside rejected.
    expect(reopenedEmpty.setBlock([15, 75, 15], 'minecraft:stone_bricks').ok).toBe(true);
    expect(reopenedEmpty.setBlock([16, 64, 0], 'minecraft:stone').ok).toBe(false);
    expect(reopenedEmpty.setBlock([-17, 64, 0], 'minecraft:stone').ok).toBe(false);
    expect(reopenedEmpty.setBlock([0, 76, 0], 'minecraft:stone').ok).toBe(false);
    expect(reopenedEmpty.getBlockCount()).toBe(1);

    // Remove last block -> save & reopen -> still valid empty scene.
    expect(reopenedEmpty.removeBlock([15, 75, 15])).toBe(true);
    expect(reopenedEmpty.getBlockCount()).toBe(0);
    const savedAfterClear = JSON.stringify(reopenedEmpty.saveArchive());
    expect(EmptyProjectSession.reopen(savedAfterClear).getBlockCount()).toBe(0);

    // Legacy archive without templateId reopens cleanly.
    const legacy = JSON.stringify({
      schema: 1,
      displayName: '旧工程',
      platform: 'java',
      version: '1.20.1',
      writableBounds: { min: [-16, 60, -16], max: [15, 75, 15] },
      planeY: 64,
      blocks: [],
    });
    expect(EmptyProjectSession.reopen(legacy).getTemplateId()).toBe('blank_world');
  });

  it('picks existing surfaces before workplane and rejects parallel rays or out-of-bounds hits', () => {
    const bounds = { min: [-16, 60, -16] as const, max: [15, 75, 15] as const };
    const existing = new Map<string, string>([['0,68,0', 'minecraft:stone']]);

    const surfaceHit = pickPlacementTarget(
      { origin: [0.5, 80, 0.5], direction: [0, -1, 0] },
      bounds,
      64,
      existing,
    );
    expect(surfaceHit.ok).toBe(true);
    expect(surfaceHit.source).toBe('existing_surface');
    expect(surfaceHit.hit).toEqual([0, 68, 0]);

    const planeHit = pickPlacementTarget(
      { origin: [2.5, 80, 3.5], direction: [0, -1, 0] },
      bounds,
      64,
      existing,
    );
    expect(planeHit.ok).toBe(true);
    expect(planeHit.source).toBe('workplane');
    expect(planeHit.hit).toEqual([2, 64, 3]);

    const parallel = pickPlacementTarget(
      { origin: [0, 66, 0], direction: [1, 0, 0] },
      bounds,
      64,
      existing,
    );
    expect(parallel.ok).toBe(false);
    expect(parallel.code).toBe('parallel_ray');

    const outside = pickPlacementTarget(
      { origin: [16.5, 80, 0.5], direction: [0, -1, 0] },
      bounds,
      64,
      existing,
    );
    expect(outside.ok).toBe(false);
    expect(outside.code).toBe('out_of_bounds');
  });
});
