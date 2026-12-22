/** Local, read-only pack. Paths are relative to the pack root, with forward slashes. */
export interface PackSource {
  readonly key: string;
  readonly name: string;
  readonly edition: 'java' | 'bedrock';
  readonly paths: ReadonlySet<string>;
  read(path: string): Promise<Uint8Array | undefined>;
}

export interface StateKey {
  readonly id: string;
  readonly properties: Readonly<Record<string, string | number | boolean>>;
}

/** Order is identical to voxel_preview: west, east, down, up, north, south. */
export type FaceIndex = 0 | 1 | 2 | 3 | 4 | 5;
export interface FaceTexture {
  pack: string;
  path: string;
  turns: 0 | 1 | 2 | 3;
  tint?: 'grass' | 'foliage' | 'water';
}

export interface TextureResolver {
  resolve(state: StateKey, face: FaceIndex): Promise<FaceTexture | undefined>;
  readonly warnings: readonly string[];
}

export type CreateResolver = (packsHighToLow: readonly PackSource[]) => TextureResolver;
