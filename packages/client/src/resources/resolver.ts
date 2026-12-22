import type { CreateResolver, FaceIndex, FaceTexture, StateKey } from './types';
import { BedrockResolver } from './resolve/bedrock';
import { PackIndex, WarningCollector } from './resolve/index';
import { JavaResolver, type CandidateFaceTexture } from './resolve/java';

function pickHighestPriority(
  a: CandidateFaceTexture | undefined,
  b: CandidateFaceTexture | undefined,
): FaceTexture | undefined {
  if (!a) {
    return b?.texture;
  }
  if (!b) {
    return a.texture;
  }
  return a.priority <= b.priority ? a.texture : b.texture;
}

export const createResolver: CreateResolver = (packsHighToLow) => {
  const warnings = new WarningCollector();
  const index = new PackIndex(packsHighToLow, warnings);
  const javaResolver = new JavaResolver(index);
  const bedrockResolver = new BedrockResolver(index);

  return {
    async resolve(state: StateKey, face: FaceIndex): Promise<FaceTexture | undefined> {
      let javaCandidate: CandidateFaceTexture | undefined;
      let bedrockCandidate: CandidateFaceTexture | undefined;

      for (const edition of index.editionOrder) {
        if (edition === 'java') {
          const faces = await javaResolver.resolveState(state);
          javaCandidate = faces?.[face];
          // Short-circuit if top-priority pack already supplied this face.
          if (javaCandidate && javaCandidate.priority === 0) {
            return javaCandidate.texture;
          }
        } else {
          const faces = await bedrockResolver.resolveState(state);
          bedrockCandidate = faces?.[face];
          if (bedrockCandidate && bedrockCandidate.priority === 0) {
            return bedrockCandidate.texture;
          }
        }
      }

      return pickHighestPriority(javaCandidate, bedrockCandidate);
    },
    get warnings(): readonly string[] {
      return warnings.list;
    },
  };
};
