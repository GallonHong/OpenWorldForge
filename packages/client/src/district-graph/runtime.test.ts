import { afterEach, describe, it, expect, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  DEFAULT_DISTRICT_SETTINGS,
  DistrictRequests,
  nextDistrictGeneration,
  validGraphSettings,
  type DistrictGraphReport,
} from './runtime';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const settings = { ...DEFAULT_DISTRICT_SETTINGS, roadShift: true };
const fixture = (generation: number): DistrictGraphReport => ({
  generation,
  ok: true,
  nodes: [],
  conflicts: [],
  backtracks: [],
  bridgeTransitionWidths: [7, 7, 7, 9, 9, 9, 9, 9],
  changed: 4,
  restored: 2,
  snapshotDigest: 'observed-snapshot',
});
afterEach(() => {
  vi.restoreAllMocks();
  ipc.mockReset();
});
describe('generation-bound district runtime', () => {
  it('keeps safe monotonic generations when the wall clock stalls or rolls back', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const a = nextDistrictGeneration();
    const b = nextDistrictGeneration();
    now.mockReturnValue(1_700_000_000_000);
    const c = nextDistrictGeneration();
    expect(Number.isSafeInteger(c)).toBe(true);
    expect([b - a, c - b]).toEqual([1, 1]);
  });
  it('discards the late response, reopens at a new generation and consumes only the latest preview', async () => {
    const old = new DistrictRequests(42, 8);
    let finish!: (r: DistrictGraphReport) => void;
    ipc.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const first = old.evaluate(settings);
    const request = ipc.mock.calls[0]![1] as { generation: number };
    expect(ipc).toHaveBeenCalledWith('district_report', {
      token: 42,
      revision: 8,
      generation: request.generation,
      settings,
    });
    ipc.mockResolvedValueOnce(undefined);
    const cancellation = old.cancel();
    const reopened = new DistrictRequests(42, 8);
    ipc.mockImplementationOnce(async (_, args) =>
      fixture((args as { generation: number }).generation),
    );
    const second = await reopened.evaluate(settings);
    finish(fixture(request.generation));
    expect(await first).toBeNull();
    await cancellation;
    expect(ipc).toHaveBeenCalledWith('district_cancel', {
      token: 42,
      generation: request.generation,
    });
    expect(second!.generation).toBeGreaterThan(request.generation);
    expect(() => reopened.takePreview({ ...second! })).toThrow('过期');
    expect(reopened.takePreview(second!)).toEqual({
      action: 'graph_preview',
      settings,
      revision: 8,
      generation: second!.generation,
      snapshotDigest: 'observed-snapshot',
    });
    expect(() => reopened.takePreview(second!)).toThrow('过期');
  });
  it('rejects mismatched generations, absent digests, and host conflicts', async () => {
    const requests = new DistrictRequests(13, 7);
    ipc.mockResolvedValueOnce(fixture(1));
    await expect(requests.evaluate(settings)).rejects.toThrow('过期');
    await requests.cancel();
    ipc.mockImplementationOnce(async (_, args) => ({
      ...fixture((args as { generation: number }).generation),
      snapshotDigest: undefined,
    }));
    await expect(requests.evaluate(settings)).rejects.toThrow('快照');
    await requests.cancel();
    ipc.mockImplementationOnce(async (_, args) => ({
      ...fixture((args as { generation: number }).generation),
      conflicts: [{ code: 'manual_conflict', message: '保留手工树', nodeId: 'road_corridor' }],
    }));
    const conflict = await requests.evaluate(settings);
    expect(() => requests.takePreview(conflict!)).toThrow('冲突');
  });
  it('rejects invalid restored parameters before contacting the host', async () => {
    const broken = { ...settings, roadWidth: 12 } as unknown as typeof settings;
    expect(validGraphSettings(settings)).toBe(true);
    await expect(new DistrictRequests(1, 0).evaluate(broken)).rejects.toThrow('参数');
    expect(ipc).not.toHaveBeenCalled();
  });
});
