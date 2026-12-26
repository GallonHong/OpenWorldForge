import { describe, it, expect } from 'vitest';
import type { CameraPose } from '@owf/viewport';
import type { BrowserView } from '../../../../packages/client/src/world-browser/desktop';
import {
  advance,
  column,
  focusPoint,
  followLayer,
  movedPose,
  needsWindow,
} from './scene-navigation';

describe('只读三维窗口定位', () => {
  const top: CameraPose = { view: 'top', target: [0, 1, 0], position: [0, 45, 0.001], zoom: 1 };
  it('跨过负坐标边界仍在原视线前后移动，不随角点小幅抖动反复换窗', () => {
    expect(advance([-1, -1], top, 1)).toEqual([-1, -17]);
    expect(advance([-1, -17], top, -1)).toEqual([-1, -1]);
    expect(advance([0, 0], { ...top, position: [-5, 2, 1] }, 1)).toEqual([16, 0]);
    expect(needsWindow([0, 0], [-1, -1])).toBe(false);
    expect(needsWindow([6, 0], [-1, -1])).toBe(true);
  });
  it('桥面、桥下和深层沿用同一世界坐标，未读取列不强制切层', () => {
    const view: BrowserView = {
      center: [-1, -1],
      tiles: [
        {
          chunkX: -1,
          chunkZ: -1,
          status: 'loaded',
          blocks: [],
          top: Array(256).fill(83),
          openY: Array(256).fill(63),
        },
      ],
    };
    expect(column(view, [-0.3, -0.9])).toEqual({ top: 83, openY: 63 });
    expect(column(view, [0, -1])).toEqual({});
    expect(followLayer(undefined, 66, 63)).toBeUndefined();
    expect(followLayer(undefined, 49, 63)).toBe(57);
    expect(followLayer(57, 49, 63)).toBe(57);
    expect(followLayer(57, 38, 63)).toBe(46);
    expect(followLayer(57, 55, 63)).toBe(63);
    expect(followLayer(57, 65, 63)).toBeUndefined();
    expect(followLayer(57, 65, undefined)).toBe(57);
  });
  it('切换局部原点时机位与观察点共同平移，飞行跟随眼睛，轨道跟随目标', () => {
    const p = {
      ...top,
      view: 'perspective' as const,
      position: [12, 10, 1] as [number, number, number],
    };
    const displaced = movedPose(p, [-16, 48, 0]);
    for (const fly of [false, true]) {
      expect(focusPoint(displaced, [0, -48, 0], fly)).toEqual(focusPoint(p, [-16, 0, 0], fly));
    }
    expect(focusPoint(p, [-16, 0, 0], true)).toEqual([-4, 10, 1]);
    expect(focusPoint(p, [-16, 0, 0], false)).toEqual([-16, 1, 0]);
  });
});
