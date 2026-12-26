// P1-22 types for offline block catalog, typed block states, eligibility, thumbnails, and 9-slot hotbar.
// Pure TypeScript, zero extra dependencies.

export type Platform = 'java' | 'bedrock';

export type PropertyValue = string | number | boolean;

export type PropertyMap = Readonly<Record<string, PropertyValue>>;

export type RestrictedReason =
  | 'lossy_group'
  | 'unmapped_target'
  | 'entity_restricted'
  | 'invalid_property'
  | 'unsupported_version'
  | 'unsupported_target_format'
  | 'cross_platform_unverified'
  | 'state_type_mismatch';

export type MaterialAllowedOp = 'sample' | 'place' | 'fill' | 'replace' | 'export';

export type PropertyValueType = 'string' | 'number' | 'boolean';

export interface BlockPropertyDef {
  readonly name: string;
  readonly defaultValue: PropertyValue;
  readonly allowedValues: readonly PropertyValue[];
  readonly valueTypes?: readonly PropertyValueType[];
}

export interface CatalogBlockEntry {
  readonly platform: Platform;
  readonly id: string; // e.g., "minecraft:oak_stairs"
  readonly bareId: string; // e.g., "oak_stairs"
  readonly keywords?: readonly string[];
  readonly zhName: string;
  readonly enName: string;
  readonly category: 'building' | 'wood' | 'stone' | 'decor' | 'wool' | 'nature' | 'redstone';
  readonly stateCount: number;
  readonly properties: readonly BlockPropertyDef[];
  /** Actual palette rows, never the Cartesian product of the Bedrock domains. */
  readonly nativeRows?: readonly PropertyMap[];
  readonly variants?: readonly {
    terms: readonly string[];
    label: string;
    row: PropertyMap;
    key: string;
  }[];
  readonly writable: boolean;
  readonly hasCrossPlatformMapping?: boolean;
  readonly restrictedReasons: readonly RestrictedReason[];
}

export interface BridgeSnapshotRaw {
  readonly source?: Record<string, unknown>;
  readonly bedrockVersion?: number;
  readonly java: Record<string, [number, ...Array<[string, string, string[]]>]>;
  readonly bedrockPalette: Array<[string, Record<string, string | number | boolean>]>;
  readonly javaToBedrock: Array<number | null>;
}

export interface CatalogStats {
  readonly javaUniqueIds: number;
  readonly javaTotalStates: number;
  readonly javaWritableIds: number;
  readonly javaRestrictedIds: number;
  readonly bedrockUniqueIds: number;
  readonly bedrockTotalStates: number;
  readonly bedrockWritableIds: number;
  readonly bedrockRestrictedIds: number;
  readonly restrictedReasonCounts: Readonly<Record<RestrictedReason, number>>;
}

export interface BlockCatalog {
  readonly stats: CatalogStats;
  readonly supportedVersions: {
    readonly java: readonly string[];
    readonly bedrock: readonly string[];
  };
  readonly java: readonly CatalogBlockEntry[];
  readonly bedrock: readonly CatalogBlockEntry[];
  readonly byPlatformId: {
    readonly java: ReadonlyMap<string, CatalogBlockEntry>;
    readonly bedrock: ReadonlyMap<string, CatalogBlockEntry>;
  };
}

/** Canonical typed material selection shared with P1-24 free-build. */
export interface MaterialSelectionRecord {
  readonly platform: Platform;
  readonly version: string;
  readonly id: string;
  readonly properties: PropertyMap;
  readonly targetFormat: 'schem' | 'mcstructure';
}

export interface MaterialValidationResult {
  readonly ok: boolean;
  readonly identityKey: string;
  readonly allowedOps: readonly MaterialAllowedOp[];
  readonly restrictedReasons: readonly RestrictedReason[];
  readonly message: string;
}

export interface MaterialValidationOptions {
  /** Must be explicitly true to allow cross-platform export hint (final authority remains Rust). */
  readonly allowCrossPlatformExport?: boolean;
}

export interface ThumbnailSlotState {
  readonly id: string;
  readonly packId: string;
  readonly status: 'ready' | 'missing_fallback';
  readonly displayLabel: string;
}

export interface ProjectHotbarState {
  readonly projectId: string;
  readonly slots: readonly (MaterialSelectionRecord | null)[];
  readonly favorites: readonly string[];
  readonly recent: readonly MaterialSelectionRecord[];
}
