import { expect, it, vi } from 'vitest';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { toggleSource, visibleLayers } from './city-workflow';
import { cityExample, type CityBuilding, type PlanDocument } from '@owf/client';
import {
  stepPoint,
  finishStreet,
  toggleLot,
  pinBuilding,
  unpin,
  issueForCity,
  type Sketch,
  useCity,
} from './city-edit';
import { record, travel, type DraftHistory } from './plan-edit';

it('手绘保留路线首点可闭合，连续同格不重复，改模式不改原图', () => {
  const doc = cityExample(true),
    base = doc.city!;
  const manual = { ...base, mode: 'manual' as const };
  expect(issueForCity(manual)).toContain('请先画');
  const sketch: Sketch = {
    points: [
      [12, -48],
      [52, -48],
      [52, 48],
      [12, 48],
    ],
    width: 3,
  };
  const ring = stepPoint(sketch, [12, -48]);
  expect(stepPoint(ring, [12, -48])).toBe(ring);
  const next = finishStreet(manual, ring);
  expect(next.streets[0]?.points).toHaveLength(5);
  expect(base.streets).toEqual([]);
  const state = record({ past: [], now: { doc }, future: [] }, { doc: { ...doc, city: next } });
  expect(travel(state, false).now.doc).toBe(doc);
  expect(travel(travel(state, false), true).now.doc.city).toEqual(next);
});
it('留空或保留只操作指定地块，锁定原点和方向，解除不依赖当前地图仍有商铺', () => {
  const base = cityExample(true).city!;
  const b: CityBuilding = {
    lotId: 'a',
    assetId: base.assets[0]!.id,
    version: 1,
    origin: [17, 64, 2],
    size: [5, 4, 5],
    rotation: 90,
    entrance: [17, 64, 3],
    path: [],
  };
  const plan = pinBuilding(base, b);
  expect(plan.pins?.[0]).toEqual({
    lotId: 'a',
    assetId: b.assetId,
    version: 1,
    origin: b.origin,
    rotation: 90,
  });
  expect(() => toggleLot(plan, 'a')).toThrow('已保留');
  expect(toggleLot(plan, 'b').pins).toEqual(plan.pins);
  expect(toggleLot(unpin(plan, 'a'), 'a').omit).toEqual(['a']);
  expect(base.pins).toBeUndefined();
});

it('城市生成流程只切换可选输入，关闭自动补路不会删除手绘线，断开商铺可在应用前接回', () => {
  const automatic = cityExample(true).city!;
  expect(() => toggleSource(automatic, 'automatic', [])).toThrow('主路');
  const original = cityExample(true, 'semi').city!;
  const manual = toggleSource(original, 'automatic', []);
  expect(manual.mode).toBe('manual');
  expect(manual.streets).toEqual(original.streets);
  const without = toggleSource(manual, 'assets', []);
  expect(without.assets).toHaveLength(0);
  expect(original.assets).toHaveLength(1);
  expect(toggleSource(without, 'assets', original.assets)).toEqual(manual);
  expect(toggleSource(manual, 'automatic', [])).toEqual(original);
  expect(visibleLayers('network')).toEqual({
    streets: true,
    lots: false,
    buildings: false,
    entrances: false,
  });
  expect(visibleLayers('entry').entrances).toBe(true);
});
it('重画桥梁保留明确授权和路宽，第三点不会破坏桥梁', () => {
  const original = cityExample(false, 'semi').city!;
  const sketch: Sketch = {
    points: [
      [12, -45],
      [12, 32],
    ],
    width: 13,
    id: 1,
    bridge: true,
  };
  expect(stepPoint(sketch, [30, 15])).toBe(sketch);
  expect(finishStreet(original, sketch).streets[0]).toEqual(sketch);
});
const transitions = [
  ['manual', 'semi'],
  ['semi', 'auto'],
  ['auto', 'manual'],
  ['manual', 'auto'],
  ['auto', 'semi'],
  ['semi', 'manual'],
] as const;
it.each(transitions)(
  '同一手绘商街 %s → %s 只在明确生成后写入历史，保留手绘路线与原位商铺',
  (from, to) => {
    const doc = cityExample(true, 'manual');
    doc.city = pinBuilding(
      { ...doc.city!, mode: from },
      {
        lotId: 'r1-18-38--1-0',
        assetId: 'owf-demo-shop',
        version: 1,
        origin: [19, 65, 43],
        size: [5, 4, 5],
        rotation: 90,
        entrance: [19, 65, 45],
        path: [
          [18, 65, 45],
          [17, 64, 45],
        ],
      },
    );
    const approved = structuredClone(doc);
    let history: DraftHistory = { past: [], now: { doc, selection: 1 }, future: [] };
    const preview = vi.fn(() => Promise.reject(Error('模式切换不应发起试算')));
    const commit = vi.fn((next: PlanDocument, selection?: number) => {
      history = record(history, { doc: next, selection });
    });
    // Exercise the actual hook's state transitions without mounting a desktop or opening a world.
    function Cycle() {
      const [step, advance] = useState(0);
      const editor = useCity(history.now.doc, undefined, commit, 1, preview);
      if (step <= 3) {
        expect(history.now.doc).toEqual(approved);
        expect(history.past).toHaveLength(0);
        expect(commit).not.toHaveBeenCalled();
        expect(preview).not.toHaveBeenCalled();
        expect(editor.plan.streets).toEqual(approved.city!.streets);
        expect(editor.plan.pins).toEqual(approved.city!.pins);
        if (step === 0 || step === 2) {
          expect(editor.pending).toBeUndefined();
          expect(editor.plan.mode).toBe(from);
          editor.change({ ...editor.plan, mode: to });
        } else {
          expect(editor.pending?.mode).toBe(to);
          if (step === 1) editor.discard();
          else editor.apply(editor.plan);
        }
        advance(step + 1);
      }
      return null;
    }
    renderToStaticMarkup(createElement(Cycle));
    expect(commit).toHaveBeenCalledTimes(1);
    expect(history.now.doc).toEqual({ ...approved, city: { ...approved.city, mode: to } });
    expect(history.past).toHaveLength(1);
    const undo = travel(history, false);
    expect(undo.now.doc).toEqual(approved);
    expect(undo.now.selection).toBe(1);
    expect(travel(undo, true).now).toEqual(history.now);
  },
);
