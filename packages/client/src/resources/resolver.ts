import type { CreateResolver, FaceIndex, FaceTexture, StateKey } from './types';
import { PackIndex, WarningCollector } from './resolve/index';
import { JavaResolver } from './resolve/java';

export const createResolver: CreateResolver = (packsHighToLow) => {
  const warnings = new WarningCollector();
  const index = new PackIndex(packsHighToLow, warnings);
  const javaResolver = new JavaResolver(index);

  return {
    async resolve(state: StateKey, face: FaceIndex): Promise<FaceTexture | undefined> {
      const faces = await javaResolver.resolveState(state);
      return faces?.[face]?.texture;
    },
    get warnings(): readonly string[] {
      return warnings.list;
    },
  };
};
