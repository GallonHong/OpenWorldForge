import { describe, it, expect } from 'vitest';
import { sourceBlocks, slot } from './index';
import { recognitionSample } from './recognition-samples';
import {
  guideAction,
  guideScene,
  type Guidance,
} from '../../../../apps/desktop/src/extraction/guide-tools';
import type { SmartCandidate } from '../../../../apps/desktop/src/extraction/SmartJob';

const item = (guidance: Guidance): SmartCandidate => ({
  id: 'a',
  kind: 'building',
  name: '甲',
  cells: [1, 4],
  manual: true,
  incomplete: false,
  guidance,
  reasons: ['待核'],
  evidence: [],
  parent: null,
});

describe('三维蒙版的完整点集', () => {
  it('创建、改点、删点均以原始槽编号提交，先前回包不被修改', () => {
    expect(guideAction(undefined, 'positive', 0)).toEqual({
      op: 'guide',
      ids: [],
      slots: [0],
      negative: [],
      shared: [],
    });
    const current = item({ positive: [1], negative: [2], shared: [4] });
    expect(guideAction(current, 'shared', 2)).toEqual({
      op: 'guide',
      ids: ['a'],
      slots: [1],
      negative: [],
      shared: [4, 2],
    });
    expect(guideAction(current, 'erase', 4)).toEqual({
      op: 'guide',
      ids: ['a'],
      slots: [1],
      negative: [2],
      shared: [],
    });
    expect(guideAction(current, 'positive', 7)).toMatchObject({
      slots: [1, 7],
      negative: [2],
      shared: [4],
    });
    expect(current.guidance).toEqual({ positive: [1], negative: [2], shared: [4] });
  });
  it('拒绝覆盖普通候选、确认项、手改项，不删除最后正点，不超过 64 格', () => {
    const current = item({ positive: [0], negative: [], shared: [] });
    expect(() => guideAction(undefined, 'negative', 1)).toThrow(/正点/);
    expect(() => guideAction(current, 'erase', 0)).toThrow(/保留/);
    expect(() => guideAction(current, 'negative', 0)).toThrow(/保留/);
    expect(() => guideAction(current, 'positive', 0)).toThrow(/已存在/);
    expect(() => guideAction({ ...current, guidance: undefined }, 'positive', 9)).toThrow(/新建/);
    expect(() => guideAction({ ...current, reasons: [] }, 'positive', 9)).toThrow(/确认/);
    const full = {
      ...current.guidance!,
      positive: Array.from({ length: 63 }, (_, i) => i),
      shared: [63],
    };
    expect(() => guideAction(item({ ...full, edited: true }), 'positive', 11)).toThrow(/手工/);
    expect(() => guideAction(item(full), 'negative', 64)).toThrow(/64/);
    expect(guideAction(item(full), 'negative', 63)).toMatchObject({ negative: [63], shared: [] });
  });
});
it('剖切在同列露出真实地板，保留楼板空洞和隔离边界，不翻转负坐标', () => {
  const src = recognitionSample('shops');
  const blocks = sourceBlocks(src);
  const scene = guideScene(src, blocks);
  const ids = blocks.map((b) => b.index);
  const at = slot([-1, 65, 0], src.size, src.min);
  const top = (cut: number, only?: Set<number>) =>
    scene
      .preview(cut, only)
      .pages.flatMap((page) =>
        page.quads
          .filter(
            (q) => q[3] === 3 && page.at[0] * 16 + q[0] === -1 && page.at[2] * 16 + q[2] === 0,
          )
          .map((q) => page.at[1] * 16 + q[1]),
      );
  expect(top(scene.high)).toEqual([70]);
  expect(top(65)).toEqual([65]);
  expect(top(70, new Set([at]))).toEqual([65]);
  expect(top(70, new Set())).toEqual([]);
  expect(scene.preview(70, new Set([at])).pages[0]?.quads).toHaveLength(6);
  expect(blocks.map((b) => b.index)).toEqual(ids);
  const shell = recognitionSample('shell');
  const shellScene = guideScene(shell, sourceBlocks(shell));
  expect(shell.holes.every((i) => shellScene.occupied[i] === 0)).toBe(true);
});
