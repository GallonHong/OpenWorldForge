import { createContext, useContext } from 'react';
import type { PackSource, StateKey } from '@owf/client';
import { stateParts } from '../../../packages/client/src/archivox/exchange-common';
import { CatalogThumbnail } from './CatalogThumbnail';
import { aliasFor } from '../../../packages/client/src/block-catalog/aliases';

// The same local stack serves the viewport, the library and the graph inspector.
export const ArtworkPacks = createContext<readonly PackSource[]>([]);
export function materialName(state: string) {
  const full = state.split('[', 1)[0]!;
  if (full.includes(':') && !full.startsWith('minecraft:')) return full;
  const id = full.replace('minecraft:', '');
  return aliasFor(id)?.zh ?? id;
}
export function materialState(state: string): StateKey {
  const { name, properties } = stateParts(state);
  return { id: name, properties };
}
export function BlockIcon({ state, size = 28 }: { state: string; size?: number }) {
  const packs = useContext(ArtworkPacks);
  return <CatalogThumbnail cube record={materialState(state)} packs={packs} size={size} />;
}
