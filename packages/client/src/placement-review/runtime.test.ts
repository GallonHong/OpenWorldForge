import { describe, it, expect, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { decodeSchematic } from '../archivox';
import { assetInput } from '../assets';
import { SUITABILITY_PRESETS } from '../suitability/scoring';
import { exampleWarehouse } from './example';
import {
  centerScope,
  placementPreview,
  queryPlacement,
  type PlacementRequest,
  type PlacementReport,
} from './runtime';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const request: PlacementRequest = {
  token: 13,
  revision: 9,
  scope: { min: [-16, 60, -16], max: [15, 75, 15] },
  settings: {
    assetId: 4,
    version: 2,
    entrance: [2, 0, 0],
    out: [0, -1],
    road: [0, 63, -13],
    searchBudget: 25600,
    weights: SUITABILITY_PRESETS.warehouse,
  },
};
const report: PlacementReport = {
  checkedNodes: 46,
  rejected: [],
  alternatives: [
    {
      id: 'candidate-9',
      anchor: [-2, 64, -4],
      rotation: 0,
      mirrored: false,
      entrances: [[0, 64, -4]],
      path: [
        [0, 63, -5],
        [0, 63, -6],
      ],
      cut: 0,
      fill: 0,
      pave: 1,
      reads: 312,
      writes: 82,
      score: 3,
    },
  ],
};

describe('placement IPC adapter', () => {
  it('sends only the immutable version, scope, settings and candidate id for host re-evaluation', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(report);
    const received = await queryPlacement(request);
    expect(invoke).toHaveBeenCalledWith('placement_report', request);
    const action = placementPreview(request, received, 'candidate-9');
    expect(action).toEqual({
      action: 'placement_preview',
      revision: 9,
      scope: request.scope,
      settings: request.settings,
      candidateId: 'candidate-9',
    });
    expect(() => placementPreview(request, received, 'previous-plan')).toThrow('失效');
  });
  it('does not accept duplicate candidates or proposals with no path', async () => {
    const proposal = report.alternatives[0]!;
    for (const alternatives of [[proposal, proposal], [{ ...proposal, path: [] }]]) {
      vi.mocked(invoke).mockResolvedValueOnce({ ...report, alternatives });
      await expect(queryPlacement(request)).rejects.toThrow('方案');
    }
  });
  it('encodes a real 5x4x5 Sponge warehouse accepted by the normal asset decoder', async () => {
    const file = await exampleWarehouse();
    const doc = await decodeSchematic(new Uint8Array(await file.arrayBuffer()));
    expect(doc.size).toEqual({ width: 5, height: 4, length: 5 });
    const at = (x: number, y: number, z: number) =>
      doc.blocks.find((b) => b.x === x && b.y === y && b.z === z)?.state;
    for (let x = 0; x < 5; x++)
      for (let z = 0; z < 5; z++) expect(at(x, 0, z)).toBe('minecraft:stone_bricks');
    for (const y of [1, 2]) expect(at(2, y, 0) ?? 'minecraft:air').toBe('minecraft:air');
    expect(at(0, 2, 2)).toBe('minecraft:glass');
    expect(at(2, 3, 2)).toBe('minecraft:spruce_planks');
    const decoded = await assetInput(file);
    expect(decoded.platform).toBe('java');
    expect(decoded.format).toBe('schem');
    expect(new TextDecoder().decode(decoded.bytes.slice(0, 4))).toBe('OWS1');
  });
});

it('proposes an explicit 32x16x32 work area without mutating the full project', () => {
  const project = { min: [-32, 60, -32], max: [31, 91, 31] } as import('../voxels').Selection;
  expect(centerScope(project, 64)).toEqual(request.scope);
  expect(project.min).toEqual([-32, 60, -32]);
  expect(centerScope(project, 91)).toEqual({ min: [-16, 76, -16], max: [15, 91, 15] });
  expect(centerScope(request.scope, 64)).toBeNull();
});
