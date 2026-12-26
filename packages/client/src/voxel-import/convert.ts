// Orchestrates GLB/OBJ parsing -> conservative voxelization -> CIELAB quantization ->
// Archivox .schem encoding & roundtrip verification -> versioned conversion report.
import { createSchematic, decodeSchematic, encodeSchematic } from '../archivox';
import type { SceneBlock } from '../archivox/scene';
import { createColorMatcher, VANILLA_PALETTE } from './palette';
import { parseGlbWithTextures, parseObj } from './parsers';
import type {
  LibraryReadyFile,
  LowConfidenceCell,
  MaterialInfo,
  ModelFormat,
  VoxelConversionReport,
  VoxelConversionResult,
  VoxelImportOptions,
} from './types';
import { voxelizeGeometry } from './voxelize';

const DEFAULT_DATA_VERSION = 3465; // Java 1.20.1 (matches Archivox default)
const MAX_LOW_CONFIDENCE_REPORT = 128;

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buf = new Uint8Array(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function detectFormat(name: string, bytes: Uint8Array, explicit?: ModelFormat): ModelFormat {
  if (explicit) return explicit;
  if (name.toLowerCase().endsWith('.glb')) return 'glb';
  if (name.toLowerCase().endsWith('.obj')) return 'obj';
  if (
    bytes.byteLength >= 4 &&
    new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true) === 0x46546c67
  ) {
    return 'glb';
  }
  return 'obj';
}

function outputSchemName(inputName: string): string {
  const base = inputName.replace(/\.(glb|obj)$/i, '').trim() || 'model';
  return base.toLowerCase().endsWith('.schem') ? base : `${base}.schem`;
}

export async function convertModelToSchematic(
  input: Uint8Array | string,
  options: VoxelImportOptions = {},
  inlineObjMaterials?: Readonly<Record<string, Partial<MaterialInfo>>>,
): Promise<VoxelConversionResult> {
  const startMs = performance.now();
  const sourceName = options.name ?? (typeof input === 'string' ? 'model.obj' : 'model.glb');
  const rawBytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const format = detectFormat(sourceName, rawBytes, options.format);
  const style = options.style ?? 'default';
  const targetMin = options.targetMin ?? [0, 0, 0];
  const dataVersion = options.dataVersion ?? DEFAULT_DATA_VERSION;
  const lowConfidenceDeltaE = options.lowConfidenceDeltaE ?? 18;

  if (options.signal?.aborted) throw new Error('转换已取消');
  options.onProgress?.({ phase: 'parse', completed: 0, total: 1 });
  const geometry =
    format === 'glb'
      ? await parseGlbWithTextures(rawBytes, sourceName, options.budgets)
      : parseObj(
          typeof input === 'string' ? input : new TextDecoder().decode(rawBytes),
          sourceName,
          inlineObjMaterials,
          options.budgets,
        );
  options.onProgress?.({ phase: 'parse', completed: 1, total: 1 });

  const { grid, sourceToVoxelMatrix } = voxelizeGeometry(geometry, {
    scale: options.scale,
    rotationYDeg: options.rotationYDeg,
    mirrorX: options.mirrorX,
    mirrorZ: options.mirrorZ,
    fillMode: options.fillMode,
    budgets: options.budgets,
    signal: options.signal,
    onProgress: options.onProgress,
  });

  if (options.signal?.aborted) throw new Error('转换已取消');
  options.onProgress?.({ phase: 'quantize', completed: 0, total: grid.cells.length });

  const matcher = createColorMatcher(style, options.allowedBlocks, lowConfidenceDeltaE);
  const blocks: SceneBlock[] = [];
  const histogram: Record<string, number> = {};
  const lowConfidenceCells: LowConfidenceCell[] = [];
  const bedrockNotes = new Set<string>();
  const paletteLookup = new Map(VANILLA_PALETTE.map((e) => [e.id, e]));

  let totalDeltaE = 0;
  let maxDeltaE = 0;
  let mismatchCount = 0;

  for (let i = 0; i < grid.cells.length; i++) {
    if ((i & 511) === 0 && options.signal?.aborted) {
      throw new Error('转换已取消');
    }
    const cell = grid.cells[i]!;
    const match = matcher.match(cell.color, cell.alphaMode);
    const id = match.entry.id;
    blocks.push({ x: cell.x, y: cell.y, z: cell.z, state: id });
    histogram[id] = (histogram[id] ?? 0) + 1;
    totalDeltaE += match.deltaE;
    if (match.deltaE > maxDeltaE) maxDeltaE = match.deltaE;
    if (match.reason !== 'exact') {
      mismatchCount += 1;
      if (lowConfidenceCells.length < MAX_LOW_CONFIDENCE_REPORT) {
        lowConfidenceCells.push({
          local: [cell.x, cell.y, cell.z],
          block: id,
          deltaE: match.deltaE,
          reason: match.reason,
        });
      }
    }
    const note = paletteLookup.get(id)?.bedrockNote;
    if (note) bedrockNotes.add(note);
  }
  options.onProgress?.({
    phase: 'quantize',
    completed: grid.cells.length,
    total: grid.cells.length,
  });

  if (options.signal?.aborted) throw new Error('转换已取消');
  options.onProgress?.({ phase: 'encode', completed: 0, total: 1 });
  const baseDoc = createSchematic(
    { width: grid.width, height: grid.height, length: grid.length },
    dataVersion,
  );
  const docWithOffset = {
    ...baseDoc,
    offset: [targetMin[0], targetMin[1], targetMin[2]] as const,
  };
  const schemBytes = await encodeSchematic(docWithOffset, blocks);
  options.onProgress?.({ phase: 'encode', completed: 1, total: 1 });

  options.onProgress?.({ phase: 'verify', completed: 0, total: 1 });
  const roundtrip = await decodeSchematic(schemBytes);
  const roundtripVerified =
    roundtrip.size.width === grid.width &&
    roundtrip.size.height === grid.height &&
    roundtrip.size.length === grid.length &&
    roundtrip.offset[0] === targetMin[0] &&
    roundtrip.offset[1] === targetMin[1] &&
    roundtrip.offset[2] === targetMin[2] &&
    roundtrip.blocks.length === blocks.length;
  if (!roundtripVerified) {
    throw new Error('Archivox .schem 往返回读校验失败（尺寸、偏移或方块数不一致）');
  }
  options.onProgress?.({ phase: 'verify', completed: 1, total: 1 });

  const [sourceSha256, schemSha256] = await Promise.all([
    sha256Hex(rawBytes),
    sha256Hex(schemBytes),
  ]);

  const sortedHistogram = Object.fromEntries(
    Object.entries(histogram).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  const durationMs = Number((performance.now() - startMs).toFixed(2));
  const estimatedPeakBytes =
    rawBytes.byteLength * 2 +
    geometry.triangles.length * 160 +
    grid.width * grid.height * grid.length * 16 +
    schemBytes.byteLength * 2;

  const report: VoxelConversionReport = {
    schema: 1,
    tool: 'owf-voxel-import',
    source: {
      name: sourceName,
      format,
      bytes: rawBytes.byteLength,
      sha256: sourceSha256,
      license: options.sourceLicense ?? 'user-supplied-or-synthetic-check-terms',
    },
    transform: {
      coordinateSystem: 'X-east_Y-up_Z-south',
      unitScale: options.scale ?? 1,
      rotationYDeg: options.rotationYDeg ?? 0,
      mirrorX: Boolean(options.mirrorX),
      mirrorZ: Boolean(options.mirrorZ),
      hasMirroredNodeMatrix: geometry.hasMirroredTransform,
      sourceBoundsMin: geometry.boundsMin,
      sourceBoundsMax: geometry.boundsMax,
      targetMin,
      sourceToVoxelMatrix,
    },
    mesh: {
      vertexCount: geometry.vertexCount,
      triangleCount: geometry.triangles.length,
      degenerateSkipped: geometry.degenerateSkipped,
      isClosedMesh: geometry.isClosedMesh,
      boundaryEdgeCount: geometry.boundaryEdgeCount,
      fillApplied: grid.fillApplied,
    },
    output: {
      format: 'schem',
      dataVersion,
      size: { width: grid.width, height: grid.height, length: grid.length },
      offset: [targetMin[0], targetMin[1], targetMin[2]],
      solidBlocks: blocks.length,
      hollowAirCells: grid.hollowAirCount,
      totalVolume: grid.width * grid.height * grid.length,
      histogram: sortedHistogram,
      schemSha256,
      roundtripVerified,
    },
    materialReport: {
      style,
      allowedPaletteSize: matcher.poolSize,
      avgDeltaE: blocks.length > 0 ? Number((totalDeltaE / blocks.length).toFixed(2)) : 0,
      maxDeltaE,
      mismatchCount,
      lowConfidenceCells,
      bedrockLossNotes: [...bedrockNotes].sort(),
    },
    placementGuard: {
      requiresKnownGround: true,
      note: '转换产物须经素材库预览放置；实际地面未知时禁止自行落块。',
    },
    performance: {
      durationMs,
      estimatedPeakBytes,
    },
    warnings: grid.warnings,
  };

  return {
    name: outputSchemName(sourceName),
    bytes: schemBytes,
    report,
  };
}

/**
 * Narrow handoff helper for AssetLibraryStore integration without touching library internals.
 */
export function toLibraryFile(result: VoxelConversionResult): LibraryReadyFile {
  return {
    name: result.name,
    format: 'schem',
    bytes: result.bytes,
    report: result.report,
  };
}
