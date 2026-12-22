import { invoke } from '@tauri-apps/api/core';
import { schematicInput } from './blueprints';
import { parsePreview, type VoxelPreview, type XYZ } from './voxels';

export const MAX_ASSETS = 16;
export const MAX_ASSET_FILE_BYTES = 16 * 1024 * 1024;

export type AssetMeta = {
  id: number;
  version: number;
  name: string;
  format: 'schem' | 'litematic' | 'nbt' | 'mcstructure';
  platform: 'java' | 'bedrock';
  size: XYZ;
  source_offset: XYZ;
  block_count: number;
  air_count: number;
  entity_count: number;
  warnings: string[];
  byte_cost: number;
};

export type PlacementIssue = {
  reason: string;
  count: number;
  sample_block: string;
  source_local: XYZ;
  target_world: XYZ;
};

export type ItemSummary = {
  slot: number;
  id: string;
  count: number;
  name?: string;
};

export type EntitySummary = {
  id: string;
  kind: string;
  custom_name?: string;
  sign_lines?: string[];
  back_sign_lines?: string[];
  items?: ItemSummary[];
};

export type EntityPlacementPreview = {
  source_local: XYZ;
  target_world: XYZ;
  summary: EntitySummary;
};

export type PlacementStats = {
  added: number;
  replaced: number;
  cleared: number;
  skipped: number;
  conflicts: number;
  entity_migrated?: number;
  entity_protected?: number;
  entity_unsupported?: number;
  first_conflict?: XYZ;
  conflict_reason?: string;
  issues?: PlacementIssue[];
  entity_previews?: EntityPlacementPreview[];
};

export type AssetPayload = {
  name: string;
  format: AssetMeta['format'];
  platform: AssetMeta['platform'];
  bytes: Uint8Array;
};

export async function assetInput(file: File): Promise<AssetPayload> {
  if (!file.size || file.size > MAX_ASSET_FILE_BYTES) {
    throw new Error('素材文件须在 16 MiB 以内');
  }
  const raw = new Uint8Array(await file.arrayBuffer());
  if (/\.(schem|litematic|nbt)$/i.test(file.name)) {
    const wrapped = await schematicInput(file.name, raw);
    const format = wrapped.blueprint?.format ?? 'schem';
    return { name: file.name, format, platform: 'java', bytes: wrapped.bytes };
  }
  if (/\.mcstructure$/i.test(file.name)) {
    if (raw.length < 4 || raw[0] !== 10) {
      throw new Error('不是有效的基岩版 .mcstructure 文件');
    }
    return { name: file.name, format: 'mcstructure', platform: 'bedrock', bytes: raw };
  }
  throw new Error('请选择 .schem、.litematic、.nbt 或 .mcstructure 素材文件');
}

export function packAssetRequest(token: number, name: string, payload: Uint8Array): Uint8Array {
  const nameBytes = new TextEncoder().encode(name);
  if (!nameBytes.length || nameBytes.length > 256) {
    throw new Error('素材文件名无效');
  }
  const body = new Uint8Array(11 + nameBytes.length + payload.length);
  const view = new DataView(body.buffer);
  body[0] = 1;
  view.setBigUint64(1, BigInt(token), true);
  view.setUint16(9, nameBytes.length, true);
  body.set(nameBytes, 11);
  body.set(payload, 11 + nameBytes.length);
  return body;
}

export async function importAsset(token: number, asset: AssetPayload): Promise<AssetMeta> {
  const body = packAssetRequest(token, asset.name, asset.bytes);
  return invoke<AssetMeta>('import_asset', body);
}

export async function removeAsset(token: number, assetId: number): Promise<VoxelPreview> {
  return parsePreview(await invoke('remove_asset', { token, assetId }));
}

export async function clearAssets(token: number): Promise<VoxelPreview> {
  return parsePreview(await invoke('clear_assets', { token }));
}
