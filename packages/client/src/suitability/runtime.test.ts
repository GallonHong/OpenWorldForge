import { it, expect, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  SUITABILITY_PRESETS,
  createRiverValleyFactSnapshot,
  evaluateSuitability,
  S1898_HAND_CANDIDATES,
} from './scoring';
import { querySuitability } from './runtime';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const weights = SUITABILITY_PRESETS.warehouse;
const request = { token: 8, revision: 4, sample: true, scope: null, weights };
const facts = createRiverValleyFactSnapshot();
const result = evaluateSuitability(S1898_HAND_CANDIDATES, weights);
const sample = { seed: 1898, facts, result, candidates: S1898_HAND_CANDIDATES };
it('loads the independent read-only sample from the host and preserves zero and null', async () => {
  vi.mocked(invoke).mockResolvedValueOnce(sample);
  const report = await querySuitability(request);
  expect(invoke).toHaveBeenCalledWith('suitability_report', request);
  expect(report).toBe(sample);
  expect(report.facts.cells[0]?.groundY).toBeNull();
  expect(report.candidates[0]?.earthworkCells).toBe(0);
});
it('refuses a mismatched result and never substitutes a local fixture on IPC failure', async () => {
  vi.mocked(invoke).mockResolvedValueOnce(sample);
  await expect(
    querySuitability({ ...request, weights: SUITABILITY_PRESETS.residence }),
  ).rejects.toThrow('参数');
  vi.mocked(invoke).mockRejectedValueOnce(Error('工程修订已变化'));
  await expect(
    querySuitability({ ...request, sample: false, scope: { min: [0, 0, 0], max: [7, 7, 7] } }),
  ).rejects.toThrow('修订');
});
