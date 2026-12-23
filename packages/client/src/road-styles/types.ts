// P1-18 shared types for world styles, road splines, field provenance, and bridge cross-sections.
// Pure TypeScript, zero extra dependencies.

export const FIELD_PRECEDENCE = [
  'locked',
  'instance',
  'road',
  'district',
  'world',
  'variant',
  'master',
] as const;

export type FieldPrecedence = (typeof FIELD_PRECEDENCE)[number];

export const MATERIAL_ROLES = [
  'road_surface',
  'sidewalk',
  'curb',
  'lane_marking',
  'lamp',
  'parapet',
  'roadbed',
] as const;

export type MaterialRole = (typeof MATERIAL_ROLES)[number];

/** Explicit `'none'` stops inheritance and represents an intentional empty choice (e.g., no lane marking). */
export type RoleValue = string | 'none';

export type StylePresetId = 'victorian_harbor' | 'modern' | 'steampunk';

export interface StyleProvenance {
  readonly source: string;
  readonly license: string;
  readonly description: string;
  readonly notes: string;
}

export interface StylePreset {
  readonly id: StylePresetId;
  readonly name: string;
  readonly provenance: StyleProvenance;
  readonly roles: Readonly<Partial<Record<MaterialRole, RoleValue>>>;
}

export type RoleLayerOverrides = Partial<Record<MaterialRole, RoleValue>>;

export type StyleLayerStack = Partial<Record<FieldPrecedence, RoleLayerOverrides>>;

export interface ResolutionTrailEntry {
  readonly source: FieldPrecedence;
  readonly value: RoleValue;
}

export interface ResolvedRoleField {
  readonly role: MaterialRole;
  readonly value: RoleValue | null;
  readonly source: FieldPrecedence | null;
  readonly locked: boolean;
  readonly explicitNone: boolean;
  readonly missingMaterial: boolean;
  readonly trail: readonly ResolutionTrailEntry[];
}

export interface StyleResolutionResult {
  readonly fields: Readonly<Record<MaterialRole, ResolvedRoleField>>;
  readonly missingRoles: readonly MaterialRole[];
  readonly ok: boolean;
  readonly diagnostics: readonly string[];
}

export type DualEndConflictMode = 'transition' | 'follow_north' | 'follow_south';

export interface CrossSectionInput {
  readonly leftSidewalk: number;
  readonly carriageway: number;
  readonly rightSidewalk: number;
  readonly minCarriageway: number;
  readonly minSidewalk: number;
  readonly openingWidth: number;
  readonly requiredApproach: number;
  readonly northApproach: number;
  readonly southApproach: number;
  readonly mirrored?: boolean;
  readonly travelAxis?: '+Z' | '-Z';
  readonly northStyle?: StylePresetId;
  readonly southStyle?: StylePresetId;
  readonly conflictMode?: DualEndConflictMode;
  readonly deckMin?: readonly [number, number, number];
  readonly deckMax?: readonly [number, number, number];
}

export type CrossSectionErrorCode =
  'invalid_profile' | 'insufficient_width' | 'half_block_shift' | 'short_approach';

export interface BlockedEndDiagnostic {
  readonly end: 'north' | 'south';
  readonly required: number;
  readonly available: number;
  readonly deficit: number;
  readonly reason: string;
  readonly suggestedParams: readonly string[];
  readonly suggestedFix?: string;
}

export interface CrossSectionSlice {
  readonly z: number;
  readonly zone: 'north_approach' | 'deck' | 'south_approach';
  readonly left: number;
  readonly carriageway: number;
  readonly right: number;
  readonly total: number;
  readonly style: StylePresetId | 'transition';
}

export interface CrossSectionPlanResult {
  readonly ok: boolean;
  readonly zeroWrite: boolean;
  readonly errorCode?: CrossSectionErrorCode;
  readonly effectiveRun: number;
  readonly travelAxis: '+Z' | '-Z';
  readonly mirrored: boolean;
  readonly outer: readonly [number, number, number];
  readonly interior: readonly [number, number, number];
  readonly centerlineShift: number;
  readonly leftOffsetFromCenter: number;
  readonly rightOffsetFromCenter: number;
  readonly deckCells: number;
  readonly deckPages: number;
  readonly styleConflict: {
    readonly detected: boolean;
    readonly northStyle: StylePresetId;
    readonly southStyle: StylePresetId;
    readonly mode: DualEndConflictMode;
    readonly summary: string;
  };
  readonly blockedEnds: readonly BlockedEndDiagnostic[];
  readonly slices: readonly CrossSectionSlice[];
  readonly diagnostics: readonly string[];
}

export interface StyleEditPreview {
  readonly id: number;
  readonly label: string;
  readonly nextLayers: StyleLayerStack;
  readonly changedRoles: readonly MaterialRole[];
  readonly resolution: StyleResolutionResult;
}
