import { invoke } from '@tauri-apps/api/core';
import type { VoxelInput } from '../voxels';

export interface RecentProject {
  name: string;
  file: string;
  folder: string;
}
const key = 'owf.project.recent.v1';
function valid(r: unknown): r is RecentProject {
  if (!r || typeof r !== 'object') return false;
  const { name, file, folder } = r as RecentProject;
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 128 &&
    typeof file === 'string' &&
    file.startsWith(name + '-') &&
    /^\d{1,20}\.owfedit$/.test(file.slice(name.length + 1)) &&
    typeof folder === 'string' &&
    folder.length <= 128 &&
    !/[\\/:]/.test(name + folder)
  );
}
export function recentProjects(): RecentProject[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(list) ? list.filter(valid).slice(0, 5) : [];
  } catch {
    return [];
  }
}
export function rememberProject(name: string, path: string, folder = '') {
  const file = path.split(/[\\/]/).at(-1) ?? '';
  const record = { name, folder, file };
  if (!valid(record)) return;
  const latest = [
    record,
    ...recentProjects().filter((r) => r.name !== name || r.folder !== folder),
  ].slice(0, 5);
  try {
    localStorage.setItem(key, JSON.stringify(latest));
  } catch {
    /* Optional preference, never changes the file. */
  }
}
export async function recentInput({ file, folder }: RecentProject): Promise<VoxelInput> {
  const bytes = await invoke<ArrayBuffer>('read_recent_project', { file, folder });
  return { name: file, bytes: new Uint8Array(bytes), projectFolder: folder };
}
