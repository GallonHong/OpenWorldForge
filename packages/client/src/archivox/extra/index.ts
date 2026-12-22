import type { SchematicDocument } from '../index';
import type { SceneBlock } from '../scene';
import type { BlueprintExportOptions, BlueprintExportResult } from '../exchange-common';
import { decodeJavaStructure, encodeJavaStructure } from './java-structure';
import { decodeLitematica, encodeLitematica } from './litematica';

export type ExtraFormat = 'litematic' | 'nbt';

export async function decodeExtra(
  format: ExtraFormat,
  bytes: Uint8Array,
): Promise<SchematicDocument> {
  switch (format) {
    case 'nbt':
      return decodeJavaStructure(bytes);
    case 'litematic':
      return decodeLitematica(bytes);
    default:
      throw new Error(`不支持的附加蓝图格式：${String(format)}。`);
  }
}

export async function encodeExtra(
  format: ExtraFormat,
  document: SchematicDocument,
  blocks: readonly SceneBlock[],
  options: BlueprintExportOptions = {},
): Promise<BlueprintExportResult> {
  switch (format) {
    case 'nbt':
      return encodeJavaStructure(document, blocks, options);
    case 'litematic':
      return encodeLitematica(document, blocks, options);
    default:
      throw new Error(`不支持的附加蓝图格式：${String(format)}。`);
  }
}
