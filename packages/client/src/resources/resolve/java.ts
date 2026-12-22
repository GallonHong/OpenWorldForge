import type { FaceIndex, FaceTexture, StateKey } from '../types';
import {
  FACE_NAMES,
  FACE_NAME_TO_INDEX,
  MAX_PARENT_DEPTH,
  MAX_TEXTURE_REF_DEPTH,
  MAX_VARIANT_EXPANSION,
  type FaceName,
} from './constants';
import { isRecord, parseNamespacedId, type PackIndex } from './index';
import { applyBlockRotation } from './java_rotation';

export interface CandidateFaceTexture {
  readonly priority: number;
  readonly texture: FaceTexture;
}

export type SixCandidateFaces = [
  CandidateFaceTexture | undefined,
  CandidateFaceTexture | undefined,
  CandidateFaceTexture | undefined,
  CandidateFaceTexture | undefined,
  CandidateFaceTexture | undefined,
  CandidateFaceTexture | undefined,
];

interface AppliedModelRef {
  readonly model: string;
  readonly x: number;
  readonly y: number;
  readonly uvlock: boolean;
}

interface RawFaceSpec {
  readonly texture: string;
  readonly rotation: number;
  readonly tintindex?: number;
}

interface ResolvedModelSpec {
  readonly textures: Record<string, string>;
  readonly faces: (RawFaceSpec | undefined)[];
  readonly defaultNamespace: string;
}

type BuiltinTemplate = Partial<Record<FaceName, string>>;

const BUILTIN_TEMPLATES: Readonly<Record<string, BuiltinTemplate>> = {
  'minecraft:block/cube_all': {
    west: '#all',
    east: '#all',
    down: '#all',
    up: '#all',
    north: '#all',
    south: '#all',
  },
  'minecraft:block/cube_column': {
    west: '#side',
    east: '#side',
    down: '#end',
    up: '#end',
    north: '#side',
    south: '#side',
  },
  'minecraft:block/cube_column_horizontal': {
    west: '#side',
    east: '#side',
    down: '#end',
    up: '#end',
    north: '#side',
    south: '#side',
  },
  'minecraft:block/cube_bottom_top': {
    west: '#side',
    east: '#side',
    down: '#bottom',
    up: '#top',
    north: '#side',
    south: '#side',
  },
  'minecraft:block/orientable': {
    west: '#side',
    east: '#side',
    down: '#top',
    up: '#top',
    north: '#front',
    south: '#side',
  },
  'minecraft:block/orientable_with_bottom': {
    west: '#side',
    east: '#side',
    down: '#bottom',
    up: '#top',
    north: '#front',
    south: '#side',
  },
  'minecraft:block/cube': {
    west: '#west',
    east: '#east',
    down: '#down',
    up: '#up',
    north: '#north',
    south: '#south',
  },
};

function emptySixFaces(): SixCandidateFaces {
  return [undefined, undefined, undefined, undefined, undefined, undefined];
}

function canonicalStateCacheKey(state: StateKey): string {
  const keys = Object.keys(state.properties).sort();
  if (keys.length === 0) {
    return state.id;
  }
  const parts = keys.map((k) => `${k}=${String(state.properties[k])}`);
  return `${state.id}[${parts.join(',')}]`;
}

function inferTint(blockPath: string, tintindex: number | undefined): FaceTexture['tint'] {
  if (tintindex === undefined || tintindex < 0) {
    return undefined;
  }
  if (blockPath.includes('water')) {
    return 'water';
  }
  if (
    blockPath.includes('leaves') ||
    blockPath.includes('vine') ||
    blockPath.includes('fern') ||
    blockPath.includes('lily_pad') ||
    blockPath.includes('sugar_cane')
  ) {
    return 'foliage';
  }
  return 'grass';
}

function normalizeParentId(rawParent: string): string | undefined {
  const parsed = parseNamespacedId(rawParent, 'minecraft');
  if (!parsed) {
    return undefined;
  }
  return `${parsed.namespace}:${parsed.path}`;
}

function isVec3Equal(raw: unknown, expected: readonly [number, number, number]): boolean {
  if (!Array.isArray(raw) || raw.length !== 3) {
    return false;
  }
  return raw[0] === expected[0] && raw[1] === expected[1] && raw[2] === expected[2];
}

function isFullUv(raw: unknown): boolean {
  if (raw === undefined) {
    return true;
  }
  if (!Array.isArray(raw) || raw.length !== 4) {
    return false;
  }
  return raw[0] === 0 && raw[1] === 0 && raw[2] === 16 && raw[3] === 16;
}

function matchConditionMap(
  cond: Record<string, unknown>,
  properties: StateKey['properties'],
): boolean {
  for (const [key, expectedRaw] of Object.entries(cond)) {
    if (key === 'OR' || key === 'AND') {
      continue;
    }
    if (
      typeof expectedRaw !== 'string' &&
      typeof expectedRaw !== 'boolean' &&
      typeof expectedRaw !== 'number'
    ) {
      return false;
    }
    if (!Object.hasOwn(properties, key)) {
      return false;
    }
    const actual = String(properties[key]);
    const options = String(expectedRaw).split('|');
    if (!options.includes(actual)) {
      return false;
    }
  }
  return true;
}

function matchWhen(when: unknown, properties: StateKey['properties']): boolean {
  if (when === undefined) {
    return true;
  }
  if (!isRecord(when)) {
    return false;
  }
  if ('OR' in when) {
    if (!Array.isArray(when.OR)) {
      return false;
    }
    return when.OR.some((branch) => isRecord(branch) && matchWhen(branch, properties));
  }
  if ('AND' in when) {
    if (!Array.isArray(when.AND)) {
      return false;
    }
    return when.AND.every((branch) => isRecord(branch) && matchWhen(branch, properties));
  }
  return matchConditionMap(when, properties);
}

export class JavaResolver {
  private readonly stateCache = new Map<string, Promise<SixCandidateFaces | undefined>>();

  constructor(private readonly index: PackIndex) {}

  resolveState(state: StateKey): Promise<SixCandidateFaces | undefined> {
    if (this.index.javaPacks.length === 0) {
      return Promise.resolve(undefined);
    }
    const cacheKey = canonicalStateCacheKey(state);
    const cached = this.stateCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    const pending = this.resolveStateUncached(state);
    this.stateCache.set(cacheKey, pending);
    return pending;
  }

  private async resolveStateUncached(state: StateKey): Promise<SixCandidateFaces | undefined> {
    const parsedId = parseNamespacedId(state.id, 'minecraft');
    if (!parsedId) {
      this.index.warnings.add('java:blockstate', `Invalid blockstate ID: ${state.id}`);
      return undefined;
    }

    const bsPath = `assets/${parsedId.namespace}/blockstates/${parsedId.path}.json`;
    const bsPack = this.index.findJavaFile(bsPath);
    if (!bsPack) {
      return undefined;
    }

    const rawBs = await this.index.readJson(bsPack, bsPath);
    if (!isRecord(rawBs)) {
      if (rawBs !== undefined) {
        this.index.warnings.add(
          `${bsPack.source.key}:${bsPath}`,
          'Blockstate root value must be a JSON object.',
        );
      }
      return undefined;
    }

    const modelRefs = this.selectModelRefs(
      `${bsPack.source.key}:${bsPath}`,
      rawBs,
      state.properties,
    );
    if (modelRefs.length === 0) {
      return undefined;
    }

    const result = emptySixFaces();
    let anyResolved = false;

    for (const ref of modelRefs) {
      const faces = await this.resolveAppliedModel(ref, parsedId.path, bsPath);
      if (!faces) {
        continue;
      }
      for (let i = 0; i < 6; i += 1) {
        const candidate = faces[i];
        if (candidate && !result[i]) {
          result[i] = candidate;
          anyResolved = true;
        }
      }
    }

    return anyResolved ? result : undefined;
  }

  private selectModelRefs(
    source: string,
    rawBs: Record<string, unknown>,
    properties: StateKey['properties'],
  ): AppliedModelRef[] {
    if (isRecord(rawBs.variants)) {
      const entries = Object.entries(rawBs.variants);
      if (entries.length > MAX_VARIANT_EXPANSION) {
        this.index.warnings.add(
          source,
          `Variant count (${entries.length}) exceeds limit (${MAX_VARIANT_EXPANSION}); truncating.`,
        );
      }
      const limit = Math.min(entries.length, MAX_VARIANT_EXPANSION);
      for (let i = 0; i < limit; i += 1) {
        const entry = entries[i];
        if (!entry) {
          continue;
        }
        const [variantKey, variantValue] = entry;
        if (!this.matchesVariantKey(variantKey, properties)) {
          continue;
        }
        const chosen = this.pickModelRef(source, variantValue);
        return chosen ? [chosen] : [];
      }
    }

    if (Array.isArray(rawBs.multipart)) {
      const refs: AppliedModelRef[] = [];
      const limit = Math.min(rawBs.multipart.length, MAX_VARIANT_EXPANSION);
      if (rawBs.multipart.length > MAX_VARIANT_EXPANSION) {
        this.index.warnings.add(
          source,
          `Multipart rule count (${rawBs.multipart.length}) exceeds limit (${MAX_VARIANT_EXPANSION}); truncating.`,
        );
      }
      for (let i = 0; i < limit; i += 1) {
        const rule: unknown = rawBs.multipart[i];
        if (!isRecord(rule)) {
          continue;
        }
        if (!matchWhen(rule.when, properties)) {
          continue;
        }
        const chosen = this.pickModelRef(source, rule.apply);
        if (chosen) {
          refs.push(chosen);
        }
      }
      return refs;
    }

    return [];
  }

  private matchesVariantKey(variantKey: string, properties: StateKey['properties']): boolean {
    if (variantKey.length === 0) {
      return true;
    }
    const pairs = variantKey.split(',');
    for (const pair of pairs) {
      const eqIdx = pair.indexOf('=');
      if (eqIdx === -1) {
        return false;
      }
      const key = pair.slice(0, eqIdx);
      const expected = pair.slice(eqIdx + 1);
      if (!Object.hasOwn(properties, key)) {
        return false;
      }
      if (String(properties[key]) !== expected) {
        return false;
      }
    }
    return true;
  }

  private pickModelRef(source: string, raw: unknown): AppliedModelRef | undefined {
    if (Array.isArray(raw)) {
      if (raw.length === 0) {
        return undefined;
      }
      let best: AppliedModelRef | undefined;
      let bestWeight = -Infinity;
      let validCount = 0;
      for (const item of raw) {
        const parsed = this.parseSingleModelRef(source, item);
        if (!parsed) {
          continue;
        }
        validCount += 1;
        if (parsed.weight > bestWeight) {
          bestWeight = parsed.weight;
          best = parsed.ref;
        }
      }
      if (validCount > 1 && best) {
        this.index.warnings.add(
          source,
          `Weighted model variants lack world coordinates; selected deterministic representative "${best.model}".`,
        );
      }
      return best;
    }
    return this.parseSingleModelRef(source, raw)?.ref;
  }

  private parseSingleModelRef(
    source: string,
    raw: unknown,
  ): { ref: AppliedModelRef; weight: number } | undefined {
    if (!isRecord(raw) || typeof raw.model !== 'string') {
      return undefined;
    }
    const x = typeof raw.x === 'number' ? raw.x : 0;
    const y = typeof raw.y === 'number' ? raw.y : 0;
    const uvlock = raw.uvlock === true;
    const weight =
      typeof raw.weight === 'number' && Number.isFinite(raw.weight) && raw.weight > 0
        ? raw.weight
        : 1;
    if (x % 90 !== 0 || y % 90 !== 0) {
      this.index.warnings.add(
        source,
        `Model "${raw.model}" uses unsupported non-right-angle rotation (x=${x}, y=${y}).`,
      );
      return undefined;
    }
    return { ref: { model: raw.model, x, y, uvlock }, weight };
  }

  private async resolveAppliedModel(
    ref: AppliedModelRef,
    blockPath: string,
    bsSource: string,
  ): Promise<SixCandidateFaces | undefined> {
    const modelSpec = await this.loadModelChain(ref.model, new Set(), 0);
    if (!modelSpec) {
      return undefined;
    }

    const out = emptySixFaces();
    let resolvedCount = 0;

    for (let srcIdx = 0; srcIdx < 6; srcIdx += 1) {
      const faceSpec = modelSpec.faces[srcIdx];
      if (!faceSpec) {
        continue;
      }
      const texRef = this.resolveTextureRef(
        faceSpec.texture,
        modelSpec.textures,
        `${bsSource}:${ref.model}`,
      );
      if (!texRef) {
        continue;
      }
      const asset = this.index.findJavaTexture(texRef, modelSpec.defaultNamespace);
      if (!asset) {
        continue;
      }
      const mapped = applyBlockRotation(
        srcIdx as FaceIndex,
        ref.x,
        ref.y,
        ref.uvlock,
        faceSpec.rotation,
      );
      if (!mapped) {
        this.index.warnings.add(
          `${bsSource}:${ref.model}`,
          `Unsupported rotation angle for face ${FACE_NAMES[srcIdx]}.`,
        );
        continue;
      }

      const tint = inferTint(blockPath, faceSpec.tintindex);
      const texture: FaceTexture = tint
        ? { pack: asset.pack.source.key, path: asset.path, turns: mapped.turns, tint }
        : { pack: asset.pack.source.key, path: asset.path, turns: mapped.turns };

      out[mapped.targetFace] = { priority: asset.pack.priority, texture };
      resolvedCount += 1;
    }

    return resolvedCount > 0 ? out : undefined;
  }

  private async loadModelChain(
    rawModelId: string,
    visited: Set<string>,
    depth: number,
  ): Promise<ResolvedModelSpec | undefined> {
    if (depth > MAX_PARENT_DEPTH) {
      this.index.warnings.add(
        'java:model',
        `Model parent chain exceeded limit (${MAX_PARENT_DEPTH}) at "${rawModelId}".`,
      );
      return undefined;
    }

    const normalized = normalizeParentId(rawModelId);
    if (!normalized) {
      this.index.warnings.add('java:model', `Rejected unsafe model reference: ${rawModelId}`);
      return undefined;
    }
    if (visited.has(normalized)) {
      this.index.warnings.add('java:model', `Detected model parent cycle at "${normalized}".`);
      return undefined;
    }

    const parsed = parseNamespacedId(normalized, 'minecraft');
    if (!parsed) {
      return undefined;
    }

    const modelPath = `assets/${parsed.namespace}/models/${parsed.path}.json`;
    const modelPack = this.index.findJavaFile(modelPath);
    if (!modelPack) {
      // Fall back to built-in template if a pack inherits directly from a vanilla template.
      const builtin = BUILTIN_TEMPLATES[normalized];
      if (!builtin) {
        return undefined;
      }
      const faces: (RawFaceSpec | undefined)[] = [
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ];
      for (const faceName of FACE_NAMES) {
        const tex = builtin[faceName];
        if (tex) {
          faces[FACE_NAME_TO_INDEX[faceName]] = { texture: tex, rotation: 0 };
        }
      }
      return { textures: {}, faces, defaultNamespace: parsed.namespace };
    }

    const rawModel = await this.index.readJson(modelPack, modelPath);
    if (!isRecord(rawModel)) {
      if (rawModel !== undefined) {
        this.index.warnings.add(
          `${modelPack.source.key}:${modelPath}`,
          'Model root value must be a JSON object.',
        );
      }
      return undefined;
    }

    visited.add(normalized);
    let parentSpec: ResolvedModelSpec | undefined;
    if (typeof rawModel.parent === 'string') {
      const parentId = normalizeParentId(rawModel.parent);
      if (!parentId) {
        this.index.warnings.add(
          `${modelPack.source.key}:${modelPath}`,
          `Rejected unsafe parent reference: ${rawModel.parent}`,
        );
        return undefined;
      }
      if (visited.has(parentId)) {
        this.index.warnings.add(
          `${modelPack.source.key}:${modelPath}`,
          `Detected model parent cycle referencing "${parentId}".`,
        );
        return undefined;
      }
      parentSpec = await this.loadModelChain(parentId, visited, depth + 1);
      if (!parentSpec) {
        return undefined;
      }
    }
    visited.delete(normalized);

    const textures: Record<string, string> = parentSpec ? { ...parentSpec.textures } : {};
    if (isRecord(rawModel.textures)) {
      for (const [key, value] of Object.entries(rawModel.textures)) {
        if (typeof value === 'string') {
          textures[key] = value;
        }
      }
    }

    let faces: (RawFaceSpec | undefined)[] = parentSpec
      ? [...parentSpec.faces]
      : [undefined, undefined, undefined, undefined, undefined, undefined];

    if (rawModel.elements !== undefined) {
      const parsedFaces = this.parseFullCubeElements(
        `${modelPack.source.key}:${modelPath}`,
        rawModel.elements,
      );
      if (!parsedFaces) {
        return undefined;
      }
      faces = parsedFaces;
    }

    return { textures, faces, defaultNamespace: parsed.namespace };
  }

  private parseFullCubeElements(
    source: string,
    rawElements: unknown,
  ): (RawFaceSpec | undefined)[] | undefined {
    if (!Array.isArray(rawElements) || rawElements.length === 0) {
      this.index.warnings.add(source, 'Model elements must be a non-empty array.');
      return undefined;
    }

    const faces: (RawFaceSpec | undefined)[] = [
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ];

    for (const element of rawElements) {
      if (!isRecord(element)) {
        this.index.warnings.add(source, 'Model element must be a JSON object.');
        return undefined;
      }
      if (!isVec3Equal(element.from, [0, 0, 0]) || !isVec3Equal(element.to, [16, 16, 16])) {
        this.index.warnings.add(
          source,
          'Non-full-cube element geometry is not supported; falling back.',
        );
        return undefined;
      }
      if (isRecord(element.rotation) && element.rotation.angle !== 0) {
        this.index.warnings.add(source, 'Rotated model element is not supported; falling back.');
        return undefined;
      }
      if (!isRecord(element.faces)) {
        continue;
      }

      for (const faceName of FACE_NAMES) {
        const rawFace = element.faces[faceName];
        if (!isRecord(rawFace) || typeof rawFace.texture !== 'string') {
          continue;
        }
        if (!isFullUv(rawFace.uv)) {
          this.index.warnings.add(
            source,
            `Cropped UV on face "${faceName}" is not supported; falling back.`,
          );
          return undefined;
        }
        const rotation = typeof rawFace.rotation === 'number' ? rawFace.rotation : 0;
        if (rotation % 90 !== 0) {
          this.index.warnings.add(
            source,
            `Non-right-angle UV rotation (${rotation}) on face "${faceName}" is not supported.`,
          );
          return undefined;
        }
        const tintindex =
          typeof rawFace.tintindex === 'number' && Number.isInteger(rawFace.tintindex)
            ? rawFace.tintindex
            : undefined;
        const idx = FACE_NAME_TO_INDEX[faceName];
        if (faces[idx]) {
          this.index.warnings.add(
            source,
            `Multiple full-cube elements define face "${faceName}"; keeping base layer.`,
          );
          continue;
        }
        faces[idx] = { texture: rawFace.texture, rotation, tintindex };
      }
    }

    return faces;
  }

  private resolveTextureRef(
    initial: string,
    textures: Readonly<Record<string, string>>,
    source: string,
  ): string | undefined {
    let current = initial;
    const seen = new Set<string>();
    for (let depth = 0; depth <= MAX_TEXTURE_REF_DEPTH; depth += 1) {
      if (!current.startsWith('#')) {
        return current;
      }
      const key = current.slice(1);
      if (key.length === 0) {
        this.index.warnings.add(source, 'Empty texture variable reference "#".');
        return undefined;
      }
      if (seen.has(key)) {
        this.index.warnings.add(source, `Detected texture variable cycle at "#${key}".`);
        return undefined;
      }
      seen.add(key);
      const next = textures[key];
      if (!next) {
        this.index.warnings.add(source, `Unresolved texture variable "#${key}".`);
        return undefined;
      }
      current = next;
    }
    this.index.warnings.add(
      source,
      `Texture variable reference chain exceeded limit (${MAX_TEXTURE_REF_DEPTH}).`,
    );
    return undefined;
  }
}
