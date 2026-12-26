// P1-24 types for free-build gestures, 9-slot hotbar, Y-axis rotation, and dual-platform cabin export.
export type Point3 = readonly [number, number, number];
export type Facing = 'north' | 'east' | 'south' | 'west';

export interface BlockMaterial {
  readonly id: string;
  readonly properties?: Readonly<Record<string, string | number | boolean>>;
}

export type GestureMode = 'place' | 'erase' | 'eyedropper' | 'pan' | 'fly';

export interface StrokeCandidate {
  readonly at: Point3;
  readonly material: BlockMaterial;
}

export interface StrokeCommitResult {
  readonly ok: boolean;
  readonly zeroWrite: boolean;
  readonly code?: 'protected_conflict' | 'cancelled' | 'blur' | 'ime_blocked' | 'empty';
  readonly netChanged: number;
  readonly conflictCoord?: Point3;
  readonly message: string;
}

export interface CabinVoxel {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly state: string;
}

export interface DualPlatformExportReport {
  readonly ok: boolean;
  readonly size: Point3;
  readonly schemBytes: number;
  readonly mcstructureBytes: number;
  readonly schemReadback: {
    readonly ok: boolean;
    readonly stairsCount: number;
    readonly glassCount: number;
    readonly doorwayIsAir: boolean;
  };
  readonly mcstructureReadback: {
    readonly ok: boolean;
    readonly stairsCount: number;
    readonly glassCount: number;
    readonly doorwayIsAir: boolean;
    readonly weirdoDirection: number | null;
  };
  readonly secondProjectPlacedCount: number;
  readonly checklist: readonly {
    readonly item: string;
    readonly java: string;
    readonly bedrock: string;
  }[];
}
