import { describe, expect, it } from 'vitest';
import {
  buildBrushTerrainAction,
  WebTerrainSession,
  type TerrainStrokeInput,
  type BrushActionOptions,
} from './terrain';

const stroke: TerrainStrokeInput = {
  start: [12, 3],
  end: [18, 9],
  hitY: 60,
  samples: [
    [12, 3],
    [18.123, 3],
    [18, 9],
  ],
};
const options: BrushActionOptions = {
  radius: 2,
  strength: 1,
  flattenTarget: 60,
  falloff: 'smooth',
  space: { kind: 'object', object_id: 1 },
  anchor: [12, 3],
};

describe('continuous terrain capture', () => {
  it('stores the complete object-relative path, detaches and replays it in one step', () => {
    const session = new WebTerrainSession();
    session.apply({
      op: 'addObject',
      name: '山脊',
      start: [12, 3],
      end: [21, 3],
      radius: 2,
      strength: 1,
      falloff: 'smooth',
      blend: { mode: 'offset', amount: 2 },
    });
    session.commit();
    const action = buildBrushTerrainAction('raise', stroke, options);
    expect(action).toMatchObject({
      op: 'brush',
      samples: [
        [0, 0],
        [6.12, 0],
        [6, 6],
      ],
    });
    session.apply(action);
    const saved = session.commit();
    expect(saved.doc.layers).toHaveLength(1);
    expect(session.undo().doc.layers).toHaveLength(0);
    expect(session.redo().doc.layers).toEqual(saved.doc.layers);
    session.apply({ op: 'moveObject', id: 1, delta: [-32, 0] });
    session.commit();
    session.apply({ op: 'deleteObject', id: 1, detach_to_world: true });
    expect(session.commit().doc.layers[0]?.samples).toEqual([
      [-20, 3],
      [expect.closeTo(-13.88, 6), 3],
      [-14, 9],
    ]);
  });
  it('rejects invalid capture and preserves the legacy straight preview', () => {
    expect(buildBrushTerrainAction('raise', { ...stroke, samples: undefined }, options).op).toBe(
      'addStroke',
    );
    for (const samples of [
      [],
      [stroke.start],
      Array(4097).fill(stroke.start),
      [stroke.start, [1, NaN], stroke.end],
    ]) {
      expect(() => buildBrushTerrainAction('smooth', { ...stroke, samples }, options)).toThrow();
    }
    expect(() =>
      buildBrushTerrainAction('smooth', stroke, { ...options, anchor: undefined }),
    ).toThrow();
  });
});
