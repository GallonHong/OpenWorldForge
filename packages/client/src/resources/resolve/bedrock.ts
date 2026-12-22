import type { FaceIndex, FaceTexture, StateKey } from '../types';
import { FACE_NAMES, MAX_VARIANT_EXPANSION, type FaceName } from './constants';
import {
  isRecord,
  isSafeRelativePath,
  parseNamespacedId,
  type IndexedPack,
  type PackIndex,
} from './index';
import type { CandidateFaceTexture, SixCandidateFaces } from './java';

interface LoadedBedrockPack {
  readonly pack: IndexedPack;
  readonly blocks: Record<string, unknown> | undefined;
  readonly terrainData: Record<string, unknown> | undefined;
  readonly flipbookTiles: ReadonlySet<string>;
  readonly flipbookPaths: ReadonlySet<string>;
}

function emptySixFaces(): SixCandidateFaces {
  return [undefined, undefined, undefined, undefined, undefined, undefined];
}

function stripPng(path: string): string {
  return path.endsWith('.png') ? path.slice(0, -4) : path;
}

function inferBedrockTint(blockPath: string, faceName: FaceName): FaceTexture['tint'] {
  if (blockPath === 'water' || blockPath === 'flowing_water') {
    return 'water';
  }
  if (
    blockPath.includes('leaves') ||
    blockPath === 'vine' ||
    blockPath === 'fern' ||
    blockPath === 'waterlily' ||
    blockPath === 'lily_pad' ||
    blockPath === 'reeds' ||
    blockPath === 'sugar_cane'
  ) {
    return 'foliage';
  }
  if ((blockPath === 'grass' || blockPath === 'grass_block') && faceName === 'up') {
    return 'grass';
  }
  return undefined;
}

function pickFaceAlias(textures: unknown, faceName: FaceName): string | undefined {
  if (typeof textures === 'string') {
    return textures;
  }
  if (!isRecord(textures)) {
    return undefined;
  }
  const direct = textures[faceName];
  if (typeof direct === 'string') {
    return direct;
  }
  if (faceName !== 'up' && faceName !== 'down') {
    const side = textures.side;
    if (typeof side === 'string') {
      return side;
    }
  }
  return undefined;
}

function collectCandidatePaths(
  entry: unknown,
  source: string,
  alias: string,
  warn: (src: string, msg: string) => void,
): string[] {
  const paths: string[] = [];

  const pushFromNode = (node: unknown): void => {
    if (paths.length >= MAX_VARIANT_EXPANSION) {
      return;
    }
    if (typeof node === 'string') {
      paths.push(node);
      return;
    }
    if (Array.isArray(node)) {
      if (node.length > 1) {
        warn(
          source,
          `Texture alias "${alias}" has ${node.length} entries; using first resolvable PNG.`,
        );
      }
      for (const item of node) {
        pushFromNode(item);
      }
      return;
    }
    if (!isRecord(node)) {
      return;
    }
    if (typeof node.path === 'string') {
      paths.push(node.path);
    }
    if (Array.isArray(node.variations)) {
      if (node.variations.length > 1) {
        warn(
          source,
          `Texture alias "${alias}" has ${node.variations.length} variations; using first resolvable PNG.`,
        );
      }
      for (const variant of node.variations) {
        if (paths.length >= MAX_VARIANT_EXPANSION) {
          break;
        }
        if (isRecord(variant) && typeof variant.path === 'string') {
          paths.push(variant.path);
        } else if (typeof variant === 'string') {
          paths.push(variant);
        }
      }
    }
  };

  if (isRecord(entry) && 'textures' in entry) {
    pushFromNode(entry.textures);
  } else {
    pushFromNode(entry);
  }

  return paths;
}

export class BedrockResolver {
  private loadedPacksPromise: Promise<readonly LoadedBedrockPack[]> | undefined;
  private readonly stateCache = new Map<string, Promise<SixCandidateFaces | undefined>>();

  constructor(private readonly index: PackIndex) {}

  resolveState(state: StateKey): Promise<SixCandidateFaces | undefined> {
    if (this.index.bedrockPacks.length === 0) {
      return Promise.resolve(undefined);
    }
    const cacheKey = state.id;
    const cached = this.stateCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    const pending = this.resolveStateUncached(state);
    this.stateCache.set(cacheKey, pending);
    return pending;
  }

  private loadPacks(): Promise<readonly LoadedBedrockPack[]> {
    if (this.loadedPacksPromise) {
      return this.loadedPacksPromise;
    }
    const pending = Promise.all(
      this.index.bedrockPacks.map(async (pack): Promise<LoadedBedrockPack> => {
        if (pack.source.paths.has('manifest.json')) {
          const manifest = await this.index.readJson(pack, 'manifest.json');
          if (manifest !== undefined && !isRecord(manifest)) {
            this.index.warnings.add(
              `${pack.source.key}:manifest.json`,
              'Bedrock manifest.json root value must be a JSON object.',
            );
          }
        }

        let blocks: Record<string, unknown> | undefined;
        if (pack.source.paths.has('blocks.json')) {
          const raw = await this.index.readJson(pack, 'blocks.json');
          if (isRecord(raw)) {
            blocks = raw;
          } else if (raw !== undefined) {
            this.index.warnings.add(
              `${pack.source.key}:blocks.json`,
              'Bedrock blocks.json root value must be a JSON object.',
            );
          }
        }

        let terrainData: Record<string, unknown> | undefined;
        if (pack.source.paths.has('textures/terrain_texture.json')) {
          const raw = await this.index.readJson(pack, 'textures/terrain_texture.json');
          if (isRecord(raw) && isRecord(raw.texture_data)) {
            terrainData = raw.texture_data;
          } else if (raw !== undefined) {
            this.index.warnings.add(
              `${pack.source.key}:textures/terrain_texture.json`,
              'Bedrock terrain_texture.json must contain a "texture_data" object.',
            );
          }
        }

        const flipbookTiles = new Set<string>();
        const flipbookPaths = new Set<string>();
        if (pack.source.paths.has('textures/flipbook_textures.json')) {
          const raw = await this.index.readJson(pack, 'textures/flipbook_textures.json');
          if (Array.isArray(raw)) {
            for (const entry of raw) {
              if (!isRecord(entry)) {
                continue;
              }
              if (typeof entry.atlas_tile === 'string') {
                flipbookTiles.add(entry.atlas_tile);
              }
              if (typeof entry.flipbook_texture === 'string') {
                flipbookPaths.add(stripPng(entry.flipbook_texture));
              }
            }
          } else if (raw !== undefined) {
            this.index.warnings.add(
              `${pack.source.key}:textures/flipbook_textures.json`,
              'Bedrock flipbook_textures.json root value must be a JSON array.',
            );
          }
        }

        return { pack, blocks, terrainData, flipbookTiles, flipbookPaths };
      }),
    );

    this.loadedPacksPromise = pending;
    return pending;
  }

  private async resolveStateUncached(state: StateKey): Promise<SixCandidateFaces | undefined> {
    const parsedId = parseNamespacedId(state.id, 'minecraft');
    if (!parsedId) {
      this.index.warnings.add('bedrock:blocks', `Invalid block ID: ${state.id}`);
      return undefined;
    }

    const loaded = await this.loadPacks();
    const fullId = `${parsedId.namespace}:${parsedId.path}`;
    const candidateKeys = parsedId.namespace === 'minecraft' ? [fullId, parsedId.path] : [fullId];

    const flipbookTiles = new Set<string>();
    const flipbookPaths = new Set<string>();
    for (const lp of loaded) {
      for (const tile of lp.flipbookTiles) {
        flipbookTiles.add(tile);
      }
      for (const fp of lp.flipbookPaths) {
        flipbookPaths.add(fp);
      }
    }

    let matchedAnyBlock = false;
    const out = emptySixFaces();
    let resolvedCount = 0;

    for (let faceIdx = 0; faceIdx < 6; faceIdx += 1) {
      const faceName = FACE_NAMES[faceIdx as FaceIndex];
      let resolved: CandidateFaceTexture | undefined;

      for (const lp of loaded) {
        if (!lp.blocks) {
          continue;
        }
        let blockDef: unknown;
        for (const key of candidateKeys) {
          if (Object.hasOwn(lp.blocks, key)) {
            blockDef = lp.blocks[key];
            matchedAnyBlock = true;
            break;
          }
        }
        if (!isRecord(blockDef) || blockDef.textures === undefined) {
          continue;
        }

        const alias = pickFaceAlias(blockDef.textures, faceName);
        if (!alias) {
          continue;
        }

        const candidate = this.resolveAlias(
          alias,
          parsedId.path,
          faceName,
          loaded,
          flipbookTiles,
          flipbookPaths,
          `${lp.pack.source.key}:blocks.json`,
        );
        if (candidate) {
          resolved = candidate;
          break;
        }
      }

      if (resolved) {
        out[faceIdx] = resolved;
        resolvedCount += 1;
      }
    }

    if (!matchedAnyBlock && parsedId.namespace !== 'minecraft') {
      this.index.warnings.add(
        `bedrock:${fullId}`,
        'Custom Bedrock block not found in blocks.json; behavior pack definition may be required.',
      );
    }

    return resolvedCount > 0 ? out : undefined;
  }

  private resolveAlias(
    alias: string,
    blockPath: string,
    faceName: FaceName,
    loaded: readonly LoadedBedrockPack[],
    flipbookTiles: ReadonlySet<string>,
    flipbookPaths: ReadonlySet<string>,
    source: string,
  ): CandidateFaceTexture | undefined {
    const isAnimatedTile = flipbookTiles.has(alias);
    let sawTga = false;
    let sawAnyPath = false;

    for (const lp of loaded) {
      const entry =
        lp.terrainData && Object.hasOwn(lp.terrainData, alias) ? lp.terrainData[alias] : undefined;
      if (entry === undefined) {
        continue;
      }

      const candidatePaths = collectCandidatePaths(
        entry,
        `${lp.pack.source.key}:textures/terrain_texture.json`,
        alias,
        (src, msg) => this.index.warnings.add(src, msg),
      );
      if (candidatePaths.length === 0) {
        continue;
      }

      for (const rawPath of candidatePaths) {
        sawAnyPath = true;
        if (!isSafeRelativePath(rawPath)) {
          this.index.warnings.add(
            `${lp.pack.source.key}:textures/terrain_texture.json`,
            `Rejected unsafe texture path "${rawPath}" for alias "${alias}".`,
          );
          continue;
        }

        const asset = this.index.findBedrockTexturePng(rawPath);
        if (asset) {
          const isAnimatedPath = isAnimatedTile || flipbookPaths.has(stripPng(rawPath));
          if (isAnimatedPath) {
            this.index.warnings.add(
              `${asset.pack.source.key}:${asset.path}`,
              `Animated Bedrock texture "${alias}" resolved to static PNG first frame.`,
            );
          }
          const tint = inferBedrockTint(blockPath, faceName);
          const texture: FaceTexture = tint
            ? { pack: asset.pack.source.key, path: asset.path, turns: 0, tint }
            : { pack: asset.pack.source.key, path: asset.path, turns: 0 };
          return { priority: asset.pack.priority, texture };
        }

        if (this.index.findBedrockTextureWithExtension(rawPath, '.tga')) {
          sawTga = true;
          this.index.warnings.add(
            source,
            `Texture alias "${alias}" resolves only to TGA ("${stripPng(rawPath)}.tga"), which cannot be decoded yet.`,
          );
        } else if (isAnimatedTile || flipbookPaths.has(stripPng(rawPath))) {
          this.index.warnings.add(
            source,
            `Texture alias "${alias}" references animated flipbook without a readable PNG.`,
          );
        }
      }
    }

    if (!sawAnyPath) {
      if (isAnimatedTile) {
        this.index.warnings.add(
          source,
          `Texture alias "${alias}" is animation-only and has no readable PNG.`,
        );
      } else {
        this.index.warnings.add(
          source,
          `Texture alias "${alias}" is missing from terrain_texture.json.`,
        );
      }
    } else if (!sawTga) {
      this.index.warnings.add(
        source,
        `No readable PNG found for Bedrock texture alias "${alias}".`,
      );
    }

    return undefined;
  }
}
