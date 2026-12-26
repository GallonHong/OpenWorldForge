import { describe, expect, it } from 'vitest';
import { createRegion, locate, moved, record, travel, type DraftHistory } from './plan-edit';
import { summarize } from './plan-map';
import { riverValleyExample, type PlanRegion } from './types';

describe('河谷规划草稿', () => {
  it('在格边吸附顶点，在格内读取列，右下边界不越界', () => {
    const box = { left: 30, top: 80, width: 512, height: 512 } as DOMRect;
    expect(locate(box, 29, 80)).toEqual({ vertex: [-64, -64], column: [-64, -64], index: 0 });
    expect(locate(box, 285, 336)).toEqual({
      vertex: [0, 0],
      column: [-1, 0],
      index: 64 * 128 + 63,
    });
    expect(locate(box, 542, 600)).toEqual({
      vertex: [64, 64],
      column: [63, 63],
      index: 128 * 128 - 1,
    });
  });
  it('整体拖到边界时保持区域与孔洞的相对位置，单点拖动只改指定顶点', () => {
    const doc = riverValleyExample();
    const r: PlanRegion = {
      ...createRegion(doc, 'forest', [
        [-60, -20],
        [-10, -20],
        [-10, 20],
        [-60, 20],
      ]),
      holes: [
        [
          [-40, -10],
          [-30, -10],
          [-30, 10],
        ],
      ],
    };
    const west = moved(r, [0, 0], [-32, 5]);
    expect(west.outer).toEqual([
      [-64, -15],
      [-14, -15],
      [-14, 25],
      [-64, 25],
    ]);
    expect(west.holes).toEqual([
      [
        [-44, -5],
        [-34, -5],
        [-34, 15],
      ],
    ]);
    const handle = moved(r, [-30, 10], [-25, 8], { ring: 1, index: 2 });
    expect(handle.outer).toEqual(r.outer);
    expect(handle.holes).toEqual([
      [
        [-40, -10],
        [-30, -10],
        [-25, 8],
      ],
    ]);
    expect(r.holes[0]?.[2]).toEqual([-30, 10]);
    expect(moved(r, [4, 5], [4, 5])).toBe(r);
  });
  it('撤销恢复原选择，新编辑清除重做分支，不复用已占用的区域编号', () => {
    const doc = riverValleyExample();
    const first: DraftHistory = { past: [], now: { doc, selection: 2 }, future: [] };
    const cut = { ...doc, regions: doc.regions.filter((r) => r.id !== 2) };
    const deleted = record(first, { doc: cut, selection: 1 });
    expect(
      createRegion(cut, 'lake', [
        [0, 0],
        [1, 1],
        [2, 0],
      ]).id,
    ).toBe(2);
    const restored = travel(deleted, false);
    expect(restored.now).toBe(first.now);
    expect(travel(restored, true)).toEqual(deleted);
    const changed = record(restored, { doc: { ...doc, seed: 9 }, selection: 3 });
    expect(travel(changed, true)).toBe(changed);
    expect(first.now.doc.seed).toEqual(riverValleyExample().seed);
  });
  it('只统计返回的列，高程、水面、树位、预留及外泄可叠加', () => {
    expect(
      summarize({
        columns: [
          [55, 64, false, true, true],
          [70, null, true, false, false],
          [56, 64, false, false, false],
        ],
      }),
    ).toEqual({ min: 55, max: 70, water: 2, trees: 1, reserved: 1, leaks: 1 });
  });
});
