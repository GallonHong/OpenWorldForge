// P1-16 versioned types for GLB / OBJ -> Minecraft .schem intelligent voxelization.
// Pure cross-runtime TypeScript (Browser + Node 24), zero extra dependencies.

export type Vec3 = readonly [number, number, number];
export type Rgba = readonly [number, number, number, number];
export type StylePreset = 'default' | 'harbor_stone' | 'warm_timber';
export type FillMode = 'auto' | 'surface' | 'solid';
export type ModelFormat = 'glb' | 'obj';

export interface VoxelImportBudgets {
  readonly maxFileBytes: number;
  readonly maxVertices: number;
  readonly maxTriangles: number;
  readonly maxGridCells: number;
  readonly maxAxisCells: number;
  readonly maxMaterials: number;
  readonly maxTextureBytes: number;
  readonly maxTexturePixels: number;
}

export const DEFAULT_VOXEL_BUDGETS: VoxelImportBudgets = Object.freeze({
  maxFileBytes: 16 * 1024 * 1024,
  maxVertices: 250_000,
  maxTriangles: 500_000,
  maxGridCells: 65_536,
  maxAxisCells: 128,
  maxMaterials: 256,
  maxTextureBytes: 8 * 1024 * 1024,
  maxTexturePixels: 2_097_152,
});

export interface DecodedTextureRef {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

export interface MaterialInfo {
  readonly name: string;
  readonly baseColor: Rgba;
  readonly alphaMode: 'OPAQUE' | 'MASK' | 'BLEND';
  readonly doubleSided?: boolean;
}

export interface Triangle {
  readonly a: Vec3;
  readonly b: Vec3;
  readonly c: Vec3;
  readonly color: Rgba;
  readonly alphaMode: 'OPAQUE' | 'MASK' | 'BLEND';
  readonly materialName: string;
  readonly uvA?: readonly [number, number];
  readonly uvB?: readonly [number, number];
  readonly uvC?: readonly [number, number];
  readonly textureIndex?: number;
}

export interface MeshGeometry {
  readonly format: ModelFormat;
  readonly sourceName: string;
  readonly triangles: readonly Triangle[];
  readonly vertexCount: number;
  readonly materialCount: number;
  readonly degenerateSkipped: number;
  readonly hasMirroredTransform: boolean;
  readonly boundsMin: Vec3;
  readonly boundsMax: Vec3;
  readonly isClosedMesh: boolean;
  readonly boundaryEdgeCount: number;
  readonly warnings: readonly string[];
  readonly textures?: readonly DecodedTextureRef[];
}

export interface PaletteEntry {
  readonly id: string;
  readonly rgb: readonly [number, number, number];
  readonly alpha: number;
  readonly translucent: boolean;
  readonly styles: readonly StylePreset[];
  readonly bedrockNote?: string;
}

export interface LowConfidenceCell {
  readonly local: readonly [number, number, number];
  readonly block: string;
  readonly deltaE: number;
  readonly reason: 'high_color_error' | 'translucent_fallback' | 'palette_constrained';
}

export interface VoxelProgressEvent {
  readonly phase: 'parse' | 'voxelize' | 'fill' | 'quantize' | 'encode' | 'verify';
  readonly completed: number;
  readonly total: number;
}

export interface VoxelImportOptions {
  readonly name?: string;
  readonly format?: ModelFormat;
  /** Blocks per meter (default 1.0). */
  readonly scale?: number;
  /** Target world minimum corner [x, y, z] aligned as schematic offset (default [0, 0, 0]). */
  readonly targetMin?: Vec3;
  /** Optional Y-axis quarter/arbitrary rotation in degrees applied before voxelization. */
  readonly rotationYDeg?: number;
  readonly mirrorX?: boolean;
  readonly mirrorZ?: boolean;
  readonly fillMode?: FillMode;
  readonly style?: StylePreset;
  /** Optional explicit allowlist of Java block IDs. */
  readonly allowedBlocks?: readonly string[];
  readonly dataVersion?: number;
  readonly budgets?: Partial<VoxelImportBudgets>;
  readonly signal?: AbortSignal;
  readonly onProgress?: (event: VoxelProgressEvent) => void;
  readonly lowConfidenceDeltaE?: number;
  readonly sourceLicense?: string;
}

export interface VoxelConversionReport {
  readonly schema: 1;
  readonly tool: 'owf-voxel-import';
  readonly source: {
    readonly name: string;
    readonly format: ModelFormat;
    readonly bytes: number;
    readonly sha256: string;
    readonly license: string;
  };
  readonly transform: {
    readonly coordinateSystem: 'X-east_Y-up_Z-south';
    readonly unitScale: number;
    readonly rotationYDeg: number;
    readonly mirrorX: boolean;
    readonly mirrorZ: boolean;
    readonly hasMirroredNodeMatrix: boolean;
    readonly sourceBoundsMin: Vec3;
    readonly sourceBoundsMax: Vec3;
    readonly targetMin: Vec3;
    readonly sourceToVoxelMatrix: readonly number[];
  };
  readonly mesh: {
    readonly vertexCount: number;
    readonly triangleCount: number;
    readonly degenerateSkipped: number;
    readonly isClosedMesh: boolean;
    readonly boundaryEdgeCount: number;
    readonly fillApplied: 'surface' | 'solid';
  };
  readonly output: {
    readonly format: 'schem';
    readonly dataVersion: number;
    readonly size: { readonly width: number; readonly height: number; readonly length: number };
    readonly offset: Vec3;
    readonly solidBlocks: number;
    readonly hollowAirCells: number;
    readonly totalVolume: number;
    readonly histogram: Readonly<Record<string, number>>;
    readonly schemSha256: string;
    readonly roundtripVerified: boolean;
  };
  readonly materialReport: {
    readonly style: StylePreset;
    readonly allowedPaletteSize: number;
    readonly avgDeltaE: number;
    readonly maxDeltaE: number;
    readonly mismatchCount: number;
    readonly lowConfidenceCells: readonly LowConfidenceCell[];
    readonly bedrockLossNotes: readonly string[];
  };
  readonly placementGuard: {
    readonly requiresKnownGround: true;
    readonly note: string;
  };
  readonly performance: {
    readonly durationMs: number;
    readonly estimatedPeakBytes: number;
  };
  readonly warnings: readonly string[];
}

export interface VoxelConversionResult {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly report: VoxelConversionReport;
}

export interface LibraryReadyFile {
  readonly name: string;
  readonly format: 'schem';
  readonly bytes: Uint8Array;
  readonly report: VoxelConversionReport;
}
