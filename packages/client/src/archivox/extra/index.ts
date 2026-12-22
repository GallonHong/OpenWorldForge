import type { SchematicDocument } from '../index';
import type { SceneBlock } from '../scene';
import type { BlueprintExportOptions, BlueprintExportResult } from '../exchange-common';
import { decodeJavaStructure } from './java-structure';

export type ExtraFormat = 'litematic' | 'nbt';

export async function decodeExtra(
  format: ExtraFormat,
  bytes: Uint8Array,
): Promise<SchematicDocument> {
  switch (format) {
    case 'nbt':
      return decodeJavaStructure(bytes);
    case 'litematic':
      throw new Error(`格式 ${format} 尚未接入。`);
    default:
      throw new Error(`不支持的附加蓝图格式：${String(format)}。`);
  }
}

export async function encodeExtra(
  format: ExtraFormat,
  _document: SchematicDocument,
  _blocks: readonly SceneBlock[],
  _options?: BlueprintExportOptions,
): Promise<BlueprintExportResult> {
  switch (format) {
    case 'nbt':
    case 'litematic':
      throw new Error(`格式 ${format} 尚未接入。`);
    default:
      throw new Error(`不支持的附加蓝图格式：${String(format)}。`);
  }
}
