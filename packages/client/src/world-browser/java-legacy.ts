import type { WorldExtraction } from './extraction';

// Release builds only. level.dat describes the source, not every chunk.
// The native reader checks each record, including old chunks in upgraded worlds.
export function java112Release(dataVersion?: number) {
  switch (dataVersion) {
    case 1139:
      return '1.12';
    case 1241:
      return '1.12.1';
    case 1343:
      return '1.12.2';
  }
}

// Editor selections carry the original exchange version, not a numeric-world conversion.
export function java112World(src: Pick<WorldExtraction, 'source' | 'dataVersion'>) {
  return src.source.platform === 'java' && !src.source.sourceId.startsWith('editor-')
    ? java112Release(src.dataVersion)
    : undefined;
}

export const legacyPlaceholder = /^owf:legacy_(\d+)_(\d+)$/;
