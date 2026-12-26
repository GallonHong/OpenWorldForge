import { invoke } from '@tauri-apps/api/core';
import type { EditStatus } from '../voxels';
import type { MaterialSelectionRecord } from '../block-catalog';
export const rotateBuildMaterial = (token: number, material: MaterialSelectionRecord) =>
  invoke<MaterialSelectionRecord>('rotate_build_material', { token, material });
import type { SelectionSpec } from '../selection-mask';
import type { AssetLibraryStore } from '../library';
import { saveVerifiedSchematic } from '../blueprints';
import { encodeVerifiedSchematic, type JavaStructurePlan } from './verified-schematic';

export async function outputProjectStructure(
  edit: EditStatus,
  selection: SelectionSpec | undefined,
  library?: AssetLibraryStore,
) {
  const { token, project } = edit;
  if (!project || edit.pending) throw Error('请先确认或取消当前修改');
  let path: string;
  let bytes: Uint8Array;
  if (project.platform === 'java') {
    const plan = await invoke<JavaStructurePlan>('project_java', { token, selection });
    bytes = await encodeVerifiedSchematic(plan);
    path = await saveVerifiedSchematic(token, bytes);
  } else {
    const raw = await invoke<ArrayBuffer>('project_bedrock', {
      token,
      selection,
      library: !!library,
    });
    const n = new DataView(raw).getUint32(0, true);
    if (!n || n > raw.byteLength - 4) throw Error('无法读取结构输出位置');
    path = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(raw, 4, n));
    bytes = new Uint8Array(raw, 4 + n);
  }
  let libraryNote = '';
  if (library) {
    try {
      const name = project.displayName + (project.platform === 'java' ? '.schem' : '.mcstructure');
      const result = await library.addBatch([new File([Uint8Array.from(bytes)], name)]);
      if (!result.added.length) throw Error(result.failed[0]?.reason ?? '无法添加素材');
      libraryNote = '已加入本地素材库 · ' + name;
    } catch (e) {
      libraryNote = '副本已保存，加入素材库失败。' + String(e);
    }
  }
  return { path, libraryNote };
}
