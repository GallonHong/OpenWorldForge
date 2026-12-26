import { invoke } from '@tauri-apps/api/core';
import {
  buildCatalogFromBridgeSnapshot,
  type BlockCatalog,
  type MaterialSelectionRecord,
  type Platform,
} from './block-catalog';
import type { XYZ } from './voxels';
export type Eligibility = { canPlace: boolean; canExport: boolean; reason?: string };
export type CatalogAccess = {
  catalog: BlockCatalog;
  platform: Platform;
  sourceVersion: number | null;
  capabilities: ReadonlyMap<string, Eligibility>;
};
let cached: Promise<BlockCatalog> | undefined;
function snapshot() {
  return (cached ??= invoke<ArrayBuffer>('block_snapshot')
    .then((data) => {
      if (!(data instanceof ArrayBuffer) || data.byteLength > 5 * 1024 * 1024)
        throw Error('目录数据无效');
      return buildCatalogFromBridgeSnapshot(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)),
      );
    })
    .catch((e) => {
      cached = undefined;
      throw e;
    }));
}
export function isMaterial(value: unknown): value is MaterialSelectionRecord {
  if (!value || typeof value !== 'object') return false;
  const v = value as MaterialSelectionRecord;
  return (
    typeof v.platform === 'string' &&
    v.platform.length <= 24 &&
    typeof v.targetFormat === 'string' &&
    v.targetFormat.length <= 24 &&
    typeof v.version === 'string' &&
    v.version.length <= 64 &&
    typeof v.id === 'string' &&
    v.id.length <= 256 &&
    /^[-a-z0-9_.]+:[-a-z0-9_./]+$/.test(v.id) &&
    !!v.properties &&
    typeof v.properties === 'object' &&
    !Array.isArray(v.properties) &&
    Object.keys(v.properties).length <= 64 &&
    Object.entries(v.properties).every(
      ([key, p]) =>
        key.length <= 256 &&
        (typeof p === 'string'
          ? p.length <= 256
          : typeof p === 'boolean' ||
            (Number.isInteger(p) && Number(p) >= -2147483648 && Number(p) <= 2147483647)),
    )
  );
}
export async function loadMaterials(token: number): Promise<CatalogAccess> {
  const [catalog, { entries, sourceVersion, platform }] = await Promise.all([
    snapshot(),
    invoke<{
      platform: Platform;
      sourceVersion: number | null;
      entries: Record<string, Eligibility>;
    }>('block_capabilities', { token }),
  ]);
  if (
    (platform !== 'java' && platform !== 'bedrock') ||
    catalog[platform].some(
      (e) =>
        !Object.hasOwn(entries, e.id) ||
        typeof entries[e.id]?.canPlace !== 'boolean' ||
        typeof entries[e.id]?.canExport !== 'boolean',
    )
  )
    throw Error('方块库与工程能力表不一致');
  return { catalog, platform, sourceVersion, capabilities: new Map(Object.entries(entries)) };
}
export const materialProbe = (token: number, material: MaterialSelectionRecord) =>
  invoke<Eligibility>('block_probe', { token, material });
export async function materialSample(token: number, at: XYZ) {
  const v = await invoke<MaterialSelectionRecord>('block_sample', { token, at });
  if (!isMaterial(v)) throw Error('方块状态无法识别');
  return v;
}
