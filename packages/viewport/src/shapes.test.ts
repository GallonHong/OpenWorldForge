import { it, expect } from 'vitest';
import * as T from 'three';
import { shapeFaces } from './shapes';
import { locateCell, pageGeometry } from './voxels';

function model(name: string, properties: Record<string, string | boolean | number>) {
  const faces = shapeFaces([15, 0, 0, 1], { id: 'minecraft:' + name, count: 1, properties });
  const geometry = pageGeometry(faces, [new T.Color(), new T.Color()]);
  const mesh = new T.Mesh(geometry, new T.MeshBasicMaterial());
  function cast(x: number, z: number) {
    const hit = new T.Raycaster(
      new T.Vector3(15 + x, 2, z),
      new T.Vector3(0, -1, 0),
    ).intersectObject(mesh)[0];
    if (!hit) return;
    const cell = locateCell([-1, 0, 0], faces[Math.floor(hit.faceIndex! / 2)]!, hit.point);
    expect(cell.at).toEqual([-1, 0, 0]);
    expect(cell.face).toBe(3);
    return hit.point.y;
  }
  return cast;
}
it('picks the actual height for slabs, snow layers and stair corners', () => {
  expect(model('stone_slab', {})(0.4, 0.4)).toBe(0.5);
  expect(model('stone_slab', { top_slot_bit: true })(0.4, 0.4)).toBe(1);
  expect(model('snow', { layers: '3' })(0.4, 0.4)).toBe(0.375);
  const outer = model('oak_stairs', { shape: 'outer_left', facing: 'north' });
  const inner = model('oak_stairs', { shape: 'inner_right', facing: 'north' });
  expect(outer(0.25, 0.25)).toBe(1);
  expect(outer(0.75, 0.25)).toBe(0.5);
  expect(inner(0.75, 0.75)).toBe(1);
  expect(inner(0.25, 0.75)).toBe(0.5);
});
it('leaves space around narrow models for rays to pass through', () => {
  const ladder = model('ladder', { facing: 'north' });
  expect(ladder(0.4, 0.25)).toBeUndefined();
  expect(ladder(0.4, 0.95)).toBe(1);
});
