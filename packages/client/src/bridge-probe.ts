import { invoke } from '@tauri-apps/api/core';
import type { XYZ } from './voxels';
import type { RoadSpec } from './road-profile';
type Pair<T> = [T, T];
export interface BridgeEvidence {
  token: number;
  sockets: Pair<{ at: XYZ; outward: XYZ; width: number }>;
  sections: Pair<XYZ>;
  lengths: Pair<number>;
  landings: Pair<XYZ>;
  gaps: XYZ[];
  water_count: number;
  clearance: number;
  lamps: number;
  repairs: [XYZ, string][];
}
export function bridgeProbe(token: number, op: RoadSpec, line?: Pair<XYZ>) {
  return invoke<BridgeEvidence>('bridge_probe', { token, op, line: line ?? null });
}
