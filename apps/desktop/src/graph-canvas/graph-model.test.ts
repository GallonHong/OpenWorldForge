import { describe, expect, it } from 'vitest';
import { slopePreset } from '@owf/client';
import {
  connect,
  fit,
  inputFor,
  issueFor,
  readBrushes,
  startPositions,
  wire,
  zoomAround,
} from './graph-model';

describe('材质节点画布', () => {
  it('断线可定位，直连范围只改选块输入，禁止错误端口', () => {
    const g = slopePreset();
    const port = inputFor('mask', 'palette')!;
    expect(inputFor('range', 'palette')).toBe(port);
    expect(inputFor('slope', 'palette')).toBeUndefined();
    const cut = connect(g.edges, port);
    expect(issueFor(cut)?.node).toBe('palette');
    const direct = connect(cut, port, 'range');
    expect(issueFor(direct)).toBeUndefined();
    expect(direct).toContainEqual(['range', 'mask']);
    expect(direct).toContainEqual(['range', 'palette']);
    expect(g.edges).toContainEqual(['mask', 'palette']);
    expect(direct.every((edge) => !!wire(edge, startPositions))).toBe(true);
  });
  it('保持鼠标下的图坐标，布局不写入笔刷', () => {
    const initial = fit(startPositions, 470, 265);
    const next = zoomAround(initial, { x: 188, y: 142 }, 1.25);
    expect((188 - next.x) / next.zoom).toBeCloseTo((188 - initial.x) / initial.zoom);
    const brush = { name: '坡地', graph: slopePreset() };
    expect(readBrushes(JSON.stringify([brush]))).toEqual([brush]);
    brush.graph.edges.pop();
    expect(() => readBrushes(JSON.stringify([brush]))).toThrow();
  });
});
