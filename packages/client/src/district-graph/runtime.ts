import { invoke } from '@tauri-apps/api/core';
import type { BacktrackRecord, Bounds3, DistrictDiffResult, ExecutionMode, Vec3 } from './types';
export interface DistrictSettings {
  roadShift: boolean;
  ridgeShift: boolean;
  pavingOnly: boolean;
  shortApproach: boolean;
  locked: boolean;
  facadeWidth: 29 | 30;
  roadWidth: 13 | 11;
  mode: ExecutionMode;
}
export const DEFAULT_DISTRICT_SETTINGS: DistrictSettings = {
  roadShift: false,
  ridgeShift: false,
  pavingOnly: false,
  shortApproach: false,
  locked: false,
  facadeWidth: 29,
  roadWidth: 13,
  mode: 'whole',
};

export interface DistrictNode {
  nodeId: string;
  label: string;
  dependencies: readonly string[];
  readCount: number;
  changeCount: number;
  cacheHit: boolean;
  recomputed?: boolean;
  inputs?: readonly string[];
  outputs?: readonly string[];
  bounds?: Bounds3;
  candidates?: readonly string[];
  rejectedCandidates?: readonly string[];
}
export interface DistrictIssue {
  code: string;
  nodeId: string;
  message: string;
  coords?: readonly Vec3[];
  segment?: string;
  suggestion?: string;
  path?: readonly string[];
}
export interface DistrictChange {
  at: Vec3;
  base: string;
  current: string;
  next: string;
  owner: string;
  action: string;
  node?: string;
}
export interface DistrictGraphReport {
  ok: boolean;
  generation: number;
  nodes: readonly DistrictNode[];
  conflicts: readonly DistrictIssue[];
  backtracks: readonly BacktrackRecord[];
  bridgeTransitionWidths: readonly number[];
  restored: number;
  changed: number;
  diff?: DistrictDiffResult;
  canPreview?: boolean;
  snapshotDigest?: string;
  changes?: readonly DistrictChange[];
}
export interface DistrictGraphPreviewAction {
  action: 'graph_preview';
  settings: DistrictSettings;
  revision: number;
  generation: number;
  snapshotDigest: string;
}

// Persist the sequence across panel unmounts. More than 1000 calls in a clock
// tick, or a backwards clock adjustment, carry into the next logical millisecond.
let latest = 0;
export function nextDistrictGeneration() {
  const value = Math.max(Date.now() * 1000, latest + 1);
  if (!Number.isSafeInteger(value)) throw Error('无法生成有效的街区请求序号');
  latest = value;
  return value;
}
export function validGraphSettings(s: DistrictSettings) {
  return (
    !!s &&
    [s.roadShift, s.ridgeShift, s.pavingOnly, s.shortApproach, s.locked].every(
      (v) => typeof v === 'boolean',
    ) &&
    (s.facadeWidth === 29 || s.facadeWidth === 30) &&
    (s.roadWidth === 13 || s.roadWidth === 11) &&
    ['whole', 'partition_forward', 'partition_shuffled', 'cleared_cache'].includes(s.mode)
  );
}

type Ticket = { generation: number; settings: DistrictSettings; report?: DistrictGraphReport };

// A session token and revision are immutable for the lifetime of this controller.
// Each candidate can be handed to the host at most once.
export class DistrictRequests {
  private current?: Ticket;
  private readonly token: number;
  private readonly revision: number;
  constructor(token: number, revision: number) {
    this.token = token;
    this.revision = revision;
  }
  cancel(): Promise<void> {
    const ticket = this.current;
    this.current = undefined;
    if (!ticket) return Promise.resolve();
    return invoke<void>('district_cancel', { token: this.token, generation: ticket.generation });
  }
  async evaluate(settings: DistrictSettings): Promise<DistrictGraphReport | null> {
    if (!validGraphSettings(settings)) throw Error('生成图参数无效，请核对道路和立面设置。');
    if (this.current) throw Error('请先取消上一次街区计算');
    const ticket: Ticket = { generation: nextDistrictGeneration(), settings: { ...settings } };
    this.current = ticket;
    try {
      const report = await invoke<DistrictGraphReport>('district_report', {
        token: this.token,
        revision: this.revision,
        generation: ticket.generation,
        settings: ticket.settings,
      });
      if (this.current !== ticket) return null;
      if (report?.generation !== ticket.generation) throw Error('已丢弃过期街区报告，请重新运行。');
      if (
        typeof report.ok !== 'boolean' ||
        !Array.isArray(report.nodes) ||
        !Array.isArray(report.conflicts) ||
        !Array.isArray(report.backtracks) ||
        !Array.isArray(report.bridgeTransitionWidths) ||
        !Number.isSafeInteger(report.changed) ||
        !Number.isSafeInteger(report.restored) ||
        report.changed < 0 ||
        report.restored < 0
      )
        throw Error('街区报告缺少有效的节点或差异信息。');
      if (report.ok && report.changed > 0 && report.canPreview !== false && !report.snapshotDigest)
        throw Error('街区报告缺少快照标识，请重新运行。');
      ticket.report = report;
      return report;
    } catch (error) {
      if (this.current !== ticket) return null;
      throw error;
    }
  }
  takePreview(report: DistrictGraphReport): DistrictGraphPreviewAction {
    const ticket = this.current;
    if (
      !ticket ||
      ticket.report !== report ||
      report.generation !== ticket.generation ||
      !report.ok ||
      report.conflicts.length ||
      !(report.canPreview ?? report.changed > 0) ||
      !report.snapshotDigest
    )
      throw Error('报告过期、冲突或没有可预览的变化，请重新运行。');
    this.current = undefined;
    return {
      action: 'graph_preview',
      settings: ticket.settings,
      revision: this.revision,
      generation: ticket.generation,
      snapshotDigest: report.snapshotDigest,
    };
  }
}
