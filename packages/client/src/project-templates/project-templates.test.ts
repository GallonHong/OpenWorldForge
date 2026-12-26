import { describe, expect, it } from 'vitest';
import { workplaneFor } from '../voxels';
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

  it('hides the working plane outside a slice and rejects device aliases', () => {
    const data = { edit: { project: intent } };
    expect(workplaneFor(data, [64, 64])).toEqual({
      min: [-16, 60, -16],
      max: [15, 75, 15],
      planeY: 64,
    });
    expect(workplaneFor(data, [65, 75])).toBeUndefined();
    expect(workplaneFor(data, [60, 63])).toBeUndefined();
    for (const displayName of ['NUL .dat', 'LPT¹.bak', 'a\u0085b'])
      expect(validateProjectCreate({ ...intent, displayName }).ok).toBe(false);
  });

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

  it('rejects i32 overflows and unsafe integers while allowing exact i32 min/max corners and keeping existing project on failure', () => {
    // Repro: origin X=2147483647, size X=32 -> max X=2147483678 overflows i32.
    const overflow = validateProjectCreate({
      ...intent,
      origin: [2147483647, 60, -16],
      size: [32, 16, 32],
    });
    expect(overflow.ok).toBe(false);
    expect(overflow.writableBounds).toBeNull();
    expect(overflow.issues.join(' ')).toContain('max.X');

    // Exactly hitting I32_MAX (2147483647) is legal.
    const exactMax = validateProjectCreate({
      ...intent,
      origin: [2147483647 - 31, 60, -16],
      size: [32, 16, 32],
    });
    expect(exactMax.ok).toBe(true);
    expect(exactMax.writableBounds?.max[0]).toBe(2147483647);

    // One block past I32_MAX fails.
    const plusOne = validateProjectCreate({
      ...intent,
      origin: [2147483647 - 30, 60, -16],
      size: [32, 16, 32],
    });
    expect(plusOne.ok).toBe(false);
    expect(plusOne.issues.join(' ')).toContain('max.X');

    // Exactly at I32_MIN (negative page) is legal; 1 below fails.
    const exactMin = validateProjectCreate({
      ...intent,
      origin: [-2147483648, 60, -16],
      size: [32, 16, 32],
    });
    expect(exactMin.ok).toBe(true);
    expect(exactMin.writableBounds?.min[0]).toBe(-2147483648);

    const underMin = validateProjectCreate({
      ...intent,
      origin: [-2147483649, 60, -16],
      size: [32, 16, 32],
    });
    expect(underMin.ok).toBe(false);
    expect(underMin.issues.join(' ')).toContain('origin.X');

    // Unsafe integer rejected.
    const unsafe = validateProjectCreate({
      ...intent,
      size: [Number.MAX_SAFE_INTEGER + 1, 16, 32],
    });
    expect(unsafe.ok).toBe(false);

    // Failed creation throws without mutating an already-open session.
    const active = EmptyProjectSession.createBlank(intent);
    active.setBlock([0, 64, 0], 'minecraft:stone');
    expect(() =>
      EmptyProjectSession.createBlank({ ...intent, origin: [2147483647, 60, -16] }),
    ).toThrow();
    expect(active.getBlockCount()).toBe(1);
  });
});

describe('template creation preflight', () => {
  const base = {
    displayName: '新建街区',
    templateId: 'superflat' as const,
    platform: 'bedrock' as const,
    version: '1.20.0',
    surfaceBlock: 'minecraft:grass',
    surfaceThickness: 2,
    origin: [-1, -1, -1] as const,
    size: [2, 3, 2] as const,
    planeY: 1,
  };
  it('counts only occupied pages across zero and saves each layer below the plane', () => {
    const result = validateProjectCreate(base);
    expect(result).toMatchObject({
      ok: true,
      estimatedCells: 12,
      estimatedPages: 8,
      surfaceCells: 8,
      surfacePages: 8,
    });
    const blocks = EmptyProjectSession.createBlank(base).saveArchive().blocks;
    expect(blocks).toHaveLength(8);
    expect([...new Set(blocks.map((b) => b[1]))].sort()).toEqual([-1, 0]);
    expect(validateProjectCreate({ ...base, surfaceThickness: 3 }).invalidFields).toContain(
      'surfaceThickness',
    );
  });
  it('distinguishes empty capacity and the allocated surface budget', () => {
    const wide = {
      ...base,
      origin: [0, 0, 0] as const,
      size: [512, 16, 512] as const,
      planeY: 1,
      surfaceThickness: 1,
    };
    const flat = validateProjectCreate(wide);
    expect(flat.ok).toBe(false);
    expect(flat.surfacePages).toBe(1024);
    expect(
      validateProjectCreate({
        ...wide,
        templateId: 'blank_world',
        surfaceBlock: null,
        surfaceThickness: 0,
      }),
    ).toMatchObject({ ok: true, surfacePages: 0, estimatedCells: 4194304 });
    expect(validateProjectCreate({ ...base, size: [513, 3, 2] }).invalidFields).toContain('size.X');
  });
  it('rejects invalid platform, template, name and missing surface', () => {
    for (const displayName of ['CON.txt', 'NUL', 'hello.', ' 文件', '目录/名称', '😀'.repeat(65)]) {
      expect(validateProjectCreate({ ...base, displayName }).invalidFields).toContain(
        'displayName',
      );
    }
    expect(validateProjectCreate({ ...base, displayName: '😀'.repeat(64) }).ok).toBe(true);
    expect(validateProjectCreate({ ...base, version: '1.20.1' }).invalidFields).toContain(
      'platform',
    );
    expect(validateProjectCreate({ ...base, surfaceBlock: null }).invalidFields).toContain(
      'surfaceBlock',
    );
    expect(validateProjectCreate({ ...base, templateId: 'blank_world' }).invalidFields).toContain(
      'surfaceBlock',
    );
  });
});
