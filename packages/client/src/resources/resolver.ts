import type { CreateResolver, FaceIndex, FaceTexture, StateKey } from './types';
import { PackIndex, WarningCollector } from './resolve/index';

export const createResolver: CreateResolver = (packsHighToLow) => {
  const warnings = new WarningCollector();
  const index = new PackIndex(packsHighToLow, warnings);

  return {
    async resolve(_state: StateKey, _face: FaceIndex): Promise<FaceTexture | undefined> {
      void index;
      return undefined;
    },
    get warnings(): readonly string[] {
      return warnings.list;
    },
  };
};
