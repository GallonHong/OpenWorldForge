// Archivox 2.0.2 (d3df54cf), Copyright 2026 ariamather. Apache-2.0.
// Modified by OpenWorldForge: isolated local types, imports, formatting and strict TS checks.
// See THIRD_PARTY.md and apps/desktop/public/licenses/ for provenance and notices.
import type { Vector } from './exchange-common';
export interface SceneBlock {
  x: number;
  y: number;
  z: number;
  state: string;
  /** Opaque typed NBT bytes, owned independently of the caller. */
  entity?: Uint8Array;
}

export type Position = { x: number; y: number; z: number };
export type PartBox = { min: Position; max: Position };
export type ScenePart = PartBox & {
  id: string;
  name: string;
  manual?: true;
  parent?: string;
  group?: string;
  note?: string;
  boxes?: PartBox[];
  cells?: Position[];
  blocks?: string[];
};
export interface LitematicaRegion {
  readonly name: string;
  /** Positions are relative to the placement origin, including negative axes. */
  readonly position: Vector;
  readonly size: Vector;
}
