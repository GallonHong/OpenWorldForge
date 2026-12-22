import type { FaceIndex } from '../types';

/** Face names in canonical order matching FaceIndex (0..5). */
export const FACE_NAMES = ['west', 'east', 'down', 'up', 'north', 'south'] as const;

export type FaceName = (typeof FACE_NAMES)[number];

export const FACE_NAME_TO_INDEX: Readonly<Record<FaceName, FaceIndex>> = {
  west: 0,
  east: 1,
  down: 2,
  up: 3,
  north: 4,
  south: 5,
};

/** Maximum allowed byte length for any single parsed JSON file (2 MiB). */
export const MAX_JSON_BYTES = 2 * 1024 * 1024;

/** Maximum allowed model `parent` inheritance chain depth. */
export const MAX_PARENT_DEPTH = 16;

/** Maximum allowed `#variable` texture reference chain depth. */
export const MAX_TEXTURE_REF_DEPTH = 16;

/** Maximum number of variant/multipart entries expanded per blockstate lookup. */
export const MAX_VARIANT_EXPANSION = 256;

/** Maximum number of deduplicated diagnostic warnings retained per resolver instance. */
export const MAX_WARNINGS = 512;
