import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EntityDetails, legacyCopyHint } from '../extraction/EntityReport';
import { entityReport } from '../../../../packages/client/src/extraction/entity-policy';
import { beforeEach, expect, it, vi } from 'vitest';
import type {
  BrowserView,
  DesktopWorld,
} from '../../../../packages/client/src/world-browser/desktop';
import {
  selectionSize,
  type ExtractionSelection,
  type ObservedWindow,
  type WorldExtraction,
} from '../../../../packages/client/src/world-browser/extraction';
import { checkAutoScope } from './WorldExtraction';
import { readPoint, worldBlockLabel } from './overview';

it('旧版未知方块保留 ID 和数据值，负坐标拾取不会将它们显示为空气', () => {
  const id = 'owf:legacy_4095_11';
  const tile = {
    chunkX: -33,
    chunkZ: -1,
    status: 'loaded' as const,
    top: Array(256).fill(64),
    blocks: Array(256).fill(id),
  };
  const point = readPoint([-513, -1], new Map([['-33,-1', tile]]), new Set(['-2,-1']));
  expect(point.label).toBe('Y 64 · 旧版未知方块 · ID 4095 · 数据值 11 · 仅供观察');
  expect(worldBlockLabel('minecraft:stone')).toBe('minecraft:stone');
});

it('旧世界在两种工作台都说明副本目标版本，不把受限方块标为无损', () => {
  const src: WorldExtraction = {
    source: {
      sourceId: 'fixture',
      displayName: '老城',
      platform: 'java',
      version: '1.12.1',
      readOnly: true,
      dimension: 'overworld',
    },
    fingerprint: 'sample',
    dataVersion: 1241,
    cells: [[0, 1]],
    holes: [],
    palette: [{ id: 'minecraft:air' }, { id: 'minecraft:stone' }],
    min: [-1, 64, -1],
    size: [1, 1, 1],
  };
  expect(legacyCopyHint(src)).toContain('Java 1.12.1 → 1.20.1');
  const geometry: WorldExtraction = {
    ...src,
    mode: 'lossless',
    geometry: true,
    restricted: [[0, '旧版方块实体']],
  };
  const html = renderToStaticMarkup(
    createElement(EntityDetails, { src: geometry, report: entityReport(geometry) }),
  );
  expect(html).toContain('旧版复核');
  expect(html).toContain('旧版方块实体');
  expect(html).not.toContain('无损');
  expect(legacyCopyHint({ ...src, dataVersion: 3465 })).toBeUndefined();
  expect(
    legacyCopyHint({ ...src, source: { ...src.source, sourceId: 'editor-5' } }),
  ).toBeUndefined();
});

// Drive the real expansion and overlap checks. Only the native discovery
// service and the immutable session reader are substituted.
const inspect = vi.hoisted(() => vi.fn());
vi.mock('../../../../packages/client/src/world-browser/preflight', () => ({
  inspectionRequest: inspect,
}));

const view: BrowserView = { center: [0, 0], tiles: [] };
const original: ExtractionSelection = {
  bounds: [
    [-2, 0, -2],
    [2, 4, 2],
  ],
  subtract: [
    [
      [-2, 1, -2],
      [-2, 1, -2],
    ],
  ],
  mode: 'building',
  geometry: true,
};

function sample(scope: ExtractionSelection): ObservedWindow {
  const size = selectionSize(scope);
  const data: ObservedWindow = {
    size,
    min: scope.bounds[0],
    mode: scope.mode,
    geometry: scope.geometry,
    blocked: [],
    cells: [],
    holes: [],
    palette: [{ id: 'minecraft:air' }, { id: 'minecraft:stone' }],
  };
  let i = 0;
  for (let y = 0; y < size[1]; y++)
    for (let z = -2; z <= 2; z++)
      for (let x = -2; x <= scope.bounds[1][0]; x++, i++) {
        if (x === -2 && y === 1 && z === -2) data.holes.push(i);
        else
          data.cells.push([i, Number(x >= -1 && x <= 3 && y >= 1 && y <= 3 && Math.abs(z) <= 1)]);
      }
  return data;
}

function reader() {
  const observe = vi.fn<DesktopWorld['observe']>(async (_, s) => sample(s));
  const extract = vi.fn<DesktopWorld['extract']>(async (_, s): Promise<WorldExtraction> => {
    const { min, size, cells, holes, palette, geometry, mode } = sample(s);
    return {
      min,
      size,
      cells,
      holes,
      palette,
      geometry,
      mode,
      fingerprint: 'a'.repeat(64),
      source: {
        sourceId: 'fixture',
        displayName: 'Test',
        platform: 'mcworld',
        version: '1',
        dimension: 'overworld',
        readOnly: true,
      },
    };
  });
  return { observe, extract };
}

beforeEach(() => {
  inspect.mockReset().mockImplementation(async (_, { input }: { input: ObservedWindow }) => ({
    candidates: [
      {
        kind: 'building',
        parent: null,
        incomplete: input.size[0] === 5,
        cells: input.cells.filter(([, id]) => id > 0).map(([i]) => i),
      },
    ],
  }));
});

it('checks only the final enlarged selection, preserving the original box, cutouts and mode', async () => {
  const session = reader(),
    signal = new AbortController().signal;
  const progress = vi.fn(),
    scope = structuredClone(original);
  const result = await checkAutoScope(session, view, scope, signal, progress);
  expect(scope).toEqual(original);
  expect(result.expansion.rounds).toBe(1);
  expect(result.expansion.reason).toContain('东');
  expect(result.expansion.selection).toEqual({
    ...original,
    bounds: [
      [-2, 0, -2],
      [5, 4, 2],
    ],
  });
  expect(result.snapshot.size).toEqual([8, 5, 5]);
  expect(result.snapshot.holes).toHaveLength(1);
  expect(session.observe).toHaveBeenCalledTimes(2);
  expect(session.extract).toHaveBeenCalledExactlyOnceWith(view, result.expansion.selection, signal);
  expect(progress).toHaveBeenCalledBefore(session.extract);
});

it('also checks the exact original scope when no candidate qualifies', async () => {
  const session = reader(),
    signal = new AbortController().signal;
  inspect.mockResolvedValueOnce({ candidates: [] });
  const result = await checkAutoScope(session, view, original, signal, vi.fn());
  expect(result.expansion.rounds).toBe(0);
  expect(result.expansion.reason).toContain('保留原框');
  expect(session.extract).toHaveBeenCalledExactlyOnceWith(view, original, signal);
});

it('cancelling a pending observation prevents any verification or handoff', async () => {
  const session = reader(),
    controller = new AbortController(),
    progress = vi.fn();
  session.observe.mockImplementationOnce(async (_, selection) => {
    controller.abort();
    return sample(selection);
  });
  await expect(
    checkAutoScope(session, view, original, controller.signal, progress),
  ).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(progress).not.toHaveBeenCalled();
  expect(session.extract).not.toHaveBeenCalled();
});

it('rejects late completion, stale sessions and failed final verification without changing the original box', async () => {
  const scope = structuredClone(original);
  const session = reader(),
    controller = new AbortController();
  const check = () => checkAutoScope(session, view, scope, controller.signal, vi.fn());
  session.extract.mockRejectedValueOnce(Error('窗口已过期'));
  await expect(check()).rejects.toThrow('窗口已过期');
  session.extract.mockRejectedValueOnce(Error('来源快照已变化'));
  await expect(check()).rejects.toThrow('来源快照已变化');
  session.extract.mockImplementationOnce(async (v, s, signal) => {
    const late = await reader().extract(v, s, signal);
    controller.abort();
    return late;
  });
  await expect(check()).rejects.toMatchObject({ name: 'AbortError' });
  await expect(check()).rejects.toMatchObject({ name: 'AbortError' });
  expect(session.extract).toHaveBeenCalledTimes(3);
  expect(scope).toEqual(original);
});
