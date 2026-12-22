import type { PackSource } from '../types';
import { MAX_JSON_BYTES, MAX_WARNINGS } from './constants';

export interface NamespacedId {
  readonly namespace: string;
  readonly path: string;
}

export interface IndexedPack {
  readonly priority: number;
  readonly source: PackSource;
}

export interface ResolvedAsset {
  readonly pack: IndexedPack;
  readonly path: string;
}

const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;
const PROTOCOL_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const NAMESPACE_RE = /^[A-Za-z0-9_.-]+$/;
const SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Validates that a logical pack-relative path is safe and case-sensitive.
 * Rejects empty strings, absolute paths, Windows drive prefixes, protocol headers,
 * backslashes, control characters, empty segments, `.` and `..`.
 */
export function isSafeRelativePath(path: string): boolean {
  if (path.length === 0) {
    return false;
  }
  if (hasControlChar(path)) {
    return false;
  }
  if (path.startsWith('/') || path.includes('\\')) {
    return false;
  }
  if (WINDOWS_DRIVE_RE.test(path) || PROTOCOL_RE.test(path) || path.includes('://')) {
    return false;
  }
  const segments = path.split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      return false;
    }
  }
  return true;
}

/**
 * Parses a namespaced identifier `<namespace>:<path>` or bare `<path>` (defaulting
 * to `defaultNamespace`). Rejects whitespace, control chars, backslashes, protocols,
 * empty or traversal segments, and multiple colons.
 */
export function parseNamespacedId(
  raw: string,
  defaultNamespace = 'minecraft',
): NamespacedId | undefined {
  if (raw.length === 0 || hasControlChar(raw) || /\s/.test(raw) || raw.includes('\\')) {
    return undefined;
  }
  if (raw.includes('://')) {
    return undefined;
  }

  let namespace = defaultNamespace;
  let path = raw;
  const colonIdx = raw.indexOf(':');
  if (colonIdx !== -1) {
    if (raw.indexOf(':', colonIdx + 1) !== -1) {
      return undefined;
    }
    namespace = raw.slice(0, colonIdx);
    path = raw.slice(colonIdx + 1);
  }

  if (!NAMESPACE_RE.test(namespace)) {
    return undefined;
  }
  if (!isSafeRelativePath(path)) {
    return undefined;
  }
  const segments = path.split('/');
  if (!segments.every((seg) => SEGMENT_RE.test(seg))) {
    return undefined;
  }

  return { namespace, path };
}

/** Deduplicated, size-bounded diagnostic warning collector scoped to one resolver. */
export class WarningCollector {
  private readonly seen = new Set<string>();
  private readonly items: string[] = [];
  private capped = false;

  add(source: string, message: string): void {
    const formatted = `[${source}] ${message}`;
    if (this.seen.has(formatted)) {
      return;
    }
    if (this.items.length >= MAX_WARNINGS) {
      if (!this.capped) {
        this.capped = true;
        this.items.push(`[resolver] Additional warnings suppressed (limit ${MAX_WARNINGS}).`);
      }
      return;
    }
    this.seen.add(formatted);
    this.items.push(formatted);
  }

  get list(): readonly string[] {
    return this.items;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Per-resolver case-sensitive pack index with independent Java / Bedrock views
 * and coalesced async byte / JSON read caches.
 */
export class PackIndex {
  readonly allPacks: readonly IndexedPack[];
  readonly javaPacks: readonly IndexedPack[];
  readonly bedrockPacks: readonly IndexedPack[];
  readonly editionOrder: readonly ('java' | 'bedrock')[];
  readonly warnings: WarningCollector;

  private readonly byteCache = new Map<string, Promise<Uint8Array | undefined>>();
  private readonly jsonCache = new Map<string, Promise<unknown | undefined>>();
  private readonly decoder = new TextDecoder('utf-8', { fatal: true });

  constructor(packsHighToLow: readonly PackSource[], warnings: WarningCollector) {
    this.warnings = warnings;
    const all: IndexedPack[] = [];
    const java: IndexedPack[] = [];
    const bedrock: IndexedPack[] = [];
    const editions: ('java' | 'bedrock')[] = [];

    for (let i = 0; i < packsHighToLow.length; i += 1) {
      const source = packsHighToLow[i];
      if (!source) {
        continue;
      }
      const indexed: IndexedPack = { priority: i, source };
      all.push(indexed);
      if (source.edition === 'java') {
        java.push(indexed);
      } else {
        bedrock.push(indexed);
      }
      if (!editions.includes(source.edition)) {
        editions.push(source.edition);
      }
    }

    this.allPacks = all;
    this.javaPacks = java;
    this.bedrockPacks = bedrock;
    this.editionOrder = editions;
  }

  findJavaFile(logicalPath: string): IndexedPack | undefined {
    if (!isSafeRelativePath(logicalPath)) {
      return undefined;
    }
    for (const pack of this.javaPacks) {
      if (pack.source.paths.has(logicalPath)) {
        return pack;
      }
    }
    return undefined;
  }

  findJavaTexture(textureRef: string, defaultNamespace = 'minecraft'): ResolvedAsset | undefined {
    const parsed = parseNamespacedId(textureRef, defaultNamespace);
    if (!parsed) {
      this.warnings.add('java:texture', `Rejected unsafe texture reference: ${textureRef}`);
      return undefined;
    }
    const cleanPath = parsed.path.endsWith('.png') ? parsed.path.slice(0, -4) : parsed.path;
    if (!isSafeRelativePath(cleanPath)) {
      this.warnings.add('java:texture', `Rejected unsafe texture path: ${textureRef}`);
      return undefined;
    }
    const logicalPath = `assets/${parsed.namespace}/textures/${cleanPath}.png`;
    const pack = this.findJavaFile(logicalPath);
    if (!pack) {
      return undefined;
    }
    return { pack, path: logicalPath };
  }

  findBedrockFile(logicalPath: string): IndexedPack | undefined {
    if (!isSafeRelativePath(logicalPath)) {
      return undefined;
    }
    for (const pack of this.bedrockPacks) {
      if (pack.source.paths.has(logicalPath)) {
        return pack;
      }
    }
    return undefined;
  }

  findBedrockFiles(logicalPath: string): readonly IndexedPack[] {
    if (!isSafeRelativePath(logicalPath)) {
      return [];
    }
    const matched: IndexedPack[] = [];
    for (const pack of this.bedrockPacks) {
      if (pack.source.paths.has(logicalPath)) {
        matched.push(pack);
      }
    }
    return matched;
  }

  findBedrockTexturePng(rawPath: string): ResolvedAsset | undefined {
    if (!isSafeRelativePath(rawPath)) {
      this.warnings.add('bedrock:texture', `Rejected unsafe texture path: ${rawPath}`);
      return undefined;
    }
    const pngPath = rawPath.endsWith('.png') ? rawPath : `${rawPath}.png`;
    const pack = this.findBedrockFile(pngPath);
    if (!pack) {
      return undefined;
    }
    return { pack, path: pngPath };
  }

  findBedrockTextureWithExtension(rawPath: string, ext: string): ResolvedAsset | undefined {
    if (!isSafeRelativePath(rawPath)) {
      return undefined;
    }
    const base = rawPath.endsWith('.png') ? rawPath.slice(0, -4) : rawPath;
    if (!isSafeRelativePath(base)) {
      return undefined;
    }
    const candidate = `${base}${ext}`;
    const pack = this.findBedrockFile(candidate);
    if (!pack) {
      return undefined;
    }
    return { pack, path: candidate };
  }

  readBytes(pack: IndexedPack, path: string): Promise<Uint8Array | undefined> {
    if (!isSafeRelativePath(path) || !pack.source.paths.has(path)) {
      return Promise.resolve(undefined);
    }
    const cacheKey = `${pack.priority}\0${path}`;
    const cached = this.byteCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const pending = Promise.resolve()
      .then(() => pack.source.read(path))
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        this.warnings.add(`${pack.source.key}:${path}`, `Failed to read resource: ${reason}`);
        return undefined;
      });
    this.byteCache.set(cacheKey, pending);
    return pending;
  }

  readJson(pack: IndexedPack, path: string): Promise<unknown | undefined> {
    if (!isSafeRelativePath(path) || !pack.source.paths.has(path)) {
      return Promise.resolve(undefined);
    }
    const cacheKey = `${pack.priority}\0${path}`;
    const cached = this.jsonCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const pending = this.readBytes(pack, path).then((bytes) => {
      if (!bytes) {
        return undefined;
      }
      if (bytes.byteLength > MAX_JSON_BYTES) {
        this.warnings.add(
          `${pack.source.key}:${path}`,
          `JSON file exceeds size limit (${bytes.byteLength} > ${MAX_JSON_BYTES} bytes).`,
        );
        return undefined;
      }
      let text: string;
      try {
        text = this.decoder.decode(bytes);
      } catch {
        this.warnings.add(`${pack.source.key}:${path}`, 'JSON file is not valid UTF-8.');
        return undefined;
      }
      try {
        return JSON.parse(text) as unknown;
      } catch (error: unknown) {
        const reason = error instanceof Error ? error.message : String(error);
        this.warnings.add(`${pack.source.key}:${path}`, `Malformed JSON: ${reason}`);
        return undefined;
      }
    });

    this.jsonCache.set(cacheKey, pending);
    return pending;
  }
}
