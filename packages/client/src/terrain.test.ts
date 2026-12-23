import { describe, expect, it } from 'vitest';
import {
  buildBrushTerrainAction,
  computeDefaultTerrainPlacement,
  WebTerrainSession,
} from './terrain';

describe('terrain client helpers & WebTerrainSession (P1-16 Rev 2)', () => {
  it('supports movable ridge object, object vs world space, detach vs remove, and lock checks', () => {
    const s = new WebTerrainSession();

    // Add ridge object at [12, -4].
    s.apply({
      op: 'addObject',
      name: '北侧山脊',
      start: [12, -4],
      end: [20, -4],
      radius: 4,
      strength: 0.9,
      falloff: 'smooth',
      blend: { mode: 'raiseTo', target: 80 },
    });
    s.commit();

    // Add object-bound stroke (relative offset [2, 1]).
    s.apply(
      buildBrushTerrainAction(
        'raise',
        { start: [14, -3], end: [14, -3], hitY: 70 },
        {
          radius: 3,
          strength: 0.8,
          falloff: 'linear',
          flattenTarget: 72,
          space: { kind: 'object', object_id: 1 },
          anchor: [12, -4],
          name: '附着坡道',
        },
      ),
    );
    s.commit();

    // Add world-space stroke fixed at [-6, -10].
    s.apply({
      op: 'addStroke',
      name: '世界石阶',
      start: [-6, -10],
      end: [-6, -10],
      radius: 2,
      strength: 1,
      falloff: 'linear',
      blend: { mode: 'set', target: 66 },
      space: { kind: 'world' },
    });
    s.commit();

    // Move ridge west by 32 blocks (T02).
    s.apply({ op: 'moveObject', id: 1, delta: [-32, 0] });
    const moved = s.commit();
    expect(moved.doc.objects[0]?.start).toEqual([-20, -4]);
    // Object stroke stays relative [2, 1], world stroke stays fixed [-6, -10].
    expect(moved.doc.layers[0]?.start).toEqual([2, 1]);
    expect(moved.doc.layers[1]?.start).toEqual([-6, -10]);

    // Lock object -> moving must throw.
    s.apply({ op: 'setLock', target: { kind: 'object', id: 1 }, locked: true });
    expect(() => s.apply({ op: 'moveObject', id: 1, delta: [4, 0] })).toThrow(/已锁定/);

    // Unlock and delete ridge with detach_to_world: true -> bakes [-20, -4] into attached stroke.
    s.apply({ op: 'setLock', target: { kind: 'object', id: 1 }, locked: false });
    s.apply({ op: 'deleteObject', id: 1, detach_to_world: true });
    const detached = s.commit();
    expect(detached.doc.objects).toHaveLength(0);
    expect(detached.doc.layers[0]?.space).toEqual({ kind: 'world' });
    expect(detached.doc.layers[0]?.start).toEqual([-18, -3]);
  });

  it('rejects protected zone collisions and discards cancelled previews without bumping revision', () => {
    const s = new WebTerrainSession();
    s.setProtectedBox([
      [-2, 60, -2],
      [2, 70, 2],
    ]);

    expect(() =>
      s.apply({
        op: 'addStroke',
        name: '侵入镇口',
        start: [0, 0],
        end: [0, 0],
        radius: 3,
        strength: 1,
        falloff: 'linear',
        blend: { mode: 'offset', amount: 4 },
        space: { kind: 'world' },
      }),
    ).toThrow(/受保护/);
    expect(s.snapshot().revision).toBe(0);
    expect(s.snapshot().pending).toBe(0);

    // Valid preview outside protected zone -> cancel leaves revision unchanged.
    const prev = s.apply({
      op: 'addStroke',
      name: '外围抬高',
      start: [20, 20],
      end: [24, 20],
      radius: 3,
      strength: 0.7,
      falloff: 'smooth',
      blend: { mode: 'offset', amount: 2 },
      space: { kind: 'world' },
    });
    expect(prev.pending).toBeGreaterThan(0);
    const cancelled = s.cancel();
    expect(cancelled.pending).toBe(0);
    expect(cancelled.revision).toBe(0);
    expect(cancelled.doc.layers).toHaveLength(0);

    // Commit, undo, redo.
    s.apply({
      op: 'addStroke',
      name: '平滑测试',
      start: [20, 20],
      end: [24, 20],
      radius: 3,
      strength: 0.5,
      falloff: 'smooth',
      blend: { mode: 'smooth', kernel_radius: 2, iterations: 1 },
      space: { kind: 'world' },
    });
    const c = s.commit();
    expect(c.revision).toBe(1);
    expect(c.doc.layers).toHaveLength(1);
    expect(s.undo().doc.layers).toHaveLength(0);
    expect(s.redo().doc.layers).toHaveLength(1);
  });

  it('distinguishes hidden vs disabled and supports layer reordering', () => {
    const s = new WebTerrainSession();
    s.apply({
      op: 'addStroke',
      name: '第一层',
      start: [10, 10],
      end: [10, 10],
      radius: 2,
      strength: 1,
      falloff: 'linear',
      blend: { mode: 'offset', amount: 1 },
      space: { kind: 'world' },
    });
    s.commit();
    s.apply({
      op: 'addStroke',
      name: '第二层',
      start: [15, 10],
      end: [15, 10],
      radius: 2,
      strength: 1,
      falloff: 'linear',
      blend: { mode: 'offset', amount: 1 },
      space: { kind: 'world' },
    });
    s.commit();

    s.apply({ op: 'updateStroke', id: 1, hidden: true });
    s.commit();
    expect(s.snapshot().doc.layers[0]?.hidden).toBe(true);
    expect(s.snapshot().doc.layers[0]?.enabled).toBe(true);

    s.apply({ op: 'reorderStroke', id: 2, to_index: 0 });
    s.commit();
    expect(s.snapshot().doc.layers.map((l) => l.name)).toEqual(['第二层', '第一层']);
  });

  it('records metadata-only lock and rename edits in history so undo preserves strokes', () => {
    const s = new WebTerrainSession();
    s.apply({
      op: 'addStroke',
      name: '抬高笔触',
      start: [0, 0],
      end: [0, 0],
      radius: 3,
      strength: 0.75,
      falloff: 'smooth',
      blend: { mode: 'offset', amount: 2 },
      space: { kind: 'world' },
    });
    s.commit();

    s.apply({ op: 'updateStroke', id: 1, name: '主坡' });
    s.apply({ op: 'setLock', target: { kind: 'layer', id: 1 }, locked: true });
    expect(s.snapshot().doc.layers[0]?.locked).toBe(true);
    expect(s.snapshot().doc.layers[0]?.name).toBe('主坡');

    const undoLock = s.undo();
    expect(undoLock.doc.layers).toHaveLength(1);
    expect(undoLock.doc.layers[0]?.locked).toBe(false);
    expect(undoLock.doc.layers[0]?.name).toBe('主坡');

    const undoRename = s.undo();
    expect(undoRename.doc.layers).toHaveLength(1);
    expect(undoRename.doc.layers[0]?.name).toBe('抬高笔触');

    const redoRename = s.redo();
    expect(redoRename.doc.layers[0]?.name).toBe('主坡');
    const redoLock = s.redo();
    expect(redoLock.doc.layers[0]?.locked).toBe(true);

    // Branch after undo drops old redo lock state.
    s.undo();
    s.apply({ op: 'updateStroke', id: 1, name: '新分支' });
    expect(s.snapshot().redo).toBe(false);
    expect(s.snapshot().doc.layers[0]?.locked).toBe(false);
    expect(s.snapshot().doc.layers[0]?.name).toBe('新分支');
  });

  it('computes default ridge and flatten placements for origin and non-origin blueprints', () => {
    // Matches makeField(112, 24, -56, -12) with Y=60..75 and flattenTarget=66.
    const centered = computeDefaultTerrainPlacement({ min: [-56, 60, -12], max: [55, 75, 11] }, 66);
    expect(centered.center).toEqual([0, 0]);
    expect(centered.ridgeStart).toEqual([-8, -2]);
    expect(centered.ridgeEnd).toEqual([8, 2]);
    expect(centered.ridgeTargetY).toBe(74);
    expect(centered.suggestedFlattenY).toBe(66);

    // Non-origin blueprint [200, 100, -180]..[231, 115, -149].
    const remote = computeDefaultTerrainPlacement(
      { min: [200, 100, -180], max: [231, 115, -149] },
      66,
    );
    expect(remote.center).toEqual([216, -164]);
    expect(remote.ridgeStart).toEqual([209, -166]);
    expect(remote.ridgeEnd).toEqual([223, -162]);
    expect(remote.suggestedFlattenY).toBe(106);
    expect(remote.ridgeTargetY).toBe(101);
  });
});
