import type { Brush, XYZ } from '../voxels';
import type { WorldSourceDescriptor } from './types';

export type ExtractionBox = [XYZ, XYZ];
export interface ExtractionSelection {
  bounds: ExtractionBox;
  subtract: ExtractionBox[];
}

/** Relative index = x + sizeX * (z + sizeZ * y). Palette zero is explicit air.
 * Holes do not appear in cells. Unknown pages never yield an extraction. */
export interface WorldExtraction {
  source: WorldSourceDescriptor;
  /** Content identity of the selected source window, independent of directory. */
  fingerprint: string;
  min: XYZ;
  size: XYZ;
  palette: Brush[];
  cells: [number, number][];
  holes: number[];
  /** Java only. Relative index and base64-encoded Archivox block entity NBT. */
  entities?: [number, string][];
}
