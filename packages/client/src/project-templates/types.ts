// P1-23 types for project templates, empty scenes, workplane picking, and recent projects.
// Pure TypeScript, zero extra dependencies.

export type Point3 = readonly [number, number, number];
export type ProjectTemplateId = 'blank_world' | 'superflat' | 'building_workbench';
export type ProjectPlatform = 'java' | 'bedrock';

export interface ProjectTemplatePreset {
  readonly id: ProjectTemplateId;
  readonly name: string;
  readonly description: string;
  readonly defaultSize: Point3;
  readonly defaultOrigin: Point3;
  readonly defaultPlaneY: number;
  readonly defaultSurfaceBlock: string | null;
}

export interface ProjectCreateIntent {
  readonly displayName: string;
  readonly templateId: ProjectTemplateId;
  readonly platform: ProjectPlatform;
  readonly version: string;
  readonly origin: Point3;
  readonly size: Point3;
  readonly planeY: number;
  readonly surfaceBlock: string | null;
  readonly surfaceThickness?: number;
}

export interface WritableBounds {
  readonly min: Point3;
  readonly max: Point3;
}

export interface ProjectValidationResult {
  readonly ok: boolean;
  readonly writableBounds: WritableBounds | null;
  readonly estimatedCells: number;
  readonly estimatedPages: number;
  readonly issues: readonly string[];
  readonly invalidFields: readonly string[];
  readonly surfacePages: number;
  readonly surfaceCells: number;
}

export interface Ray3 {
  readonly origin: Point3;
  readonly direction: Point3;
}

export interface WorkplaneGridMeta {
  readonly planeY: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly ephemeral: true; // NEVER serialized into saved world blocks.
}

export interface PickTargetResult {
  readonly ok: boolean;
  readonly source?: 'existing_surface' | 'workplane';
  readonly code?: 'parallel_ray' | 'behind_origin' | 'out_of_bounds';
  readonly hit?: Point3;
  readonly message: string;
}

export interface SavedEmptyProjectArchive {
  readonly schema: 1;
  readonly displayName: string;
  readonly templateId?: ProjectTemplateId;
  readonly platform: ProjectPlatform;
  readonly version: string;
  readonly writableBounds: WritableBounds;
  readonly planeY: number;
  readonly blocks: ReadonlyArray<readonly [number, number, number, string]>;
}

export interface RecentProjectEntry {
  readonly id: string;
  readonly displayName: string;
  readonly platform: ProjectPlatform;
  readonly templateId: ProjectTemplateId;
  readonly updatedAt: string;
}
