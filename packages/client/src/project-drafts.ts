import { fileInput, type EditStatus, type VoxelInput } from './voxels';
import { digest } from './world-browser/source';
import { invoke } from '@tauri-apps/api/core';
export { isTauri } from '@tauri-apps/api/core';

export type DraftEntry = {
  key: string;
  name: string;
  stamp: number;
  size: number;
  revision: number;
};
export type DraftSource = {
  sourceKey: string;
  name: string;
  edit?: Pick<EditStatus, 'token' | 'revision' | 'pending' | 'dirty' | 'project'>;
  draftStamp?: number;
};
const hash = /^[a-f0-9]{64}$/;
export const draftKey = (source: string) =>
  hash.test(source) ? Promise.resolve(source) : digest(new TextEncoder().encode(source));
function valid(d: DraftEntry) {
  return (
    d &&
    hash.test(d.key) &&
    Number.isSafeInteger(d.stamp) &&
    d.stamp > 0 &&
    Number.isSafeInteger(d.revision) &&
    d.revision >= 0 &&
    Number.isSafeInteger(d.size) &&
    d.size >= 10 &&
    d.size <= 66 * 1024 * 1024 + 8 &&
    typeof d.name === 'string' &&
    !!d.name.trim() &&
    Array.from(d.name).length <= 128 &&
    !/[\\/:]/.test(d.name)
  );
}
export const listDrafts = async () => {
  const entries = await invoke<DraftEntry[]>('list_drafts');
  if (!Array.isArray(entries) || !entries.every(valid)) throw Error('本机草稿列表无效，请刷新');
  return entries;
};
export const discardDraft = (e: DraftEntry) =>
  invoke<void>('discard_draft', { key: e.key, stamp: e.stamp });
export async function draftInput(entry: DraftEntry): Promise<VoxelInput> {
  if (!valid(entry)) throw Error('草稿信息无效，请刷新最近工程');
  const bytes = await invoke<ArrayBuffer>('read_draft', { key: entry.key, stamp: entry.stamp });
  if (bytes.byteLength !== entry.size) throw Error('草稿长度已变化，请刷新最近工程');
  // fileInput unwraps OWE1 for the Java gzip/OWJ1 case and creates the
  // Archivox transport. Never send a raw Java OWE1 directly to Editor::open.
  const input = await fileInput(
    new File([bytes], entry.name.replace(/\.owfedit$/i, '') + '.owfedit'),
  );
  return { ...input, draftKey: entry.key, draftStamp: entry.stamp };
}

function draftName(name: string) {
  return Array.from(
    name
      .split(/[\\/]/)
      .at(-1)
      ?.replace(/[\x00-\x1f:/\\]/g, ' ')
      .trim() || '未命名工程',
  )
    .slice(0, 128)
    .join('');
}

export type FirstWrite = () => Promise<{
  key: string;
  name: string;
  accept: (entry: DraftEntry) => void;
}>;

export class DraftWriter {
  private last?: number;
  private stamp?: number;
  private key?: Promise<string>;
  private task?: Promise<boolean>;
  private ignored = false;
  private latest: DraftSource;
  constructor(
    input: DraftSource,
    private readonly onSaved: (entry: DraftEntry) => void,
    private readonly onError: (e: unknown) => void,
  ) {
    this.latest = input;
    this.stamp = input.draftStamp;
    // Existing files and restored drafts start clean, including a manual
    // save whose historical revision is non-zero.
    if (input.edit && !input.edit.dirty) this.last = input.edit.revision;
  }
  update(input: DraftSource) {
    if (!this.latest.edit && input.edit && !input.edit.dirty) this.last = input.edit.revision;
    this.latest = input;
  }
  async firstWrite() {
    const { sourceKey, name, edit } = this.latest;
    if (!sourceKey || !edit || edit.revision !== 0 || this.ignored)
      throw Error('工作副本已变化，请重新选择');
    const key = await (this.key ??= draftKey(sourceKey));
    if (this.ignored || sourceKey !== this.latest.sourceKey)
      throw Error('工作副本已变化，请重新选择');
    return {
      key,
      name: draftName(name),
      accept: (entry: DraftEntry) => {
        if (this.ignored || sourceKey !== this.latest.sourceKey) return;
        if (!valid(entry) || entry.key !== key || entry.revision !== 1)
          throw Error('首次修改的草稿回执无效');
        this.stamp = entry.stamp;
        this.last = entry.revision;
        this.onSaved(entry);
      },
    };
  }
  invalidate() {
    this.ignored = true;
  }
  get pending() {
    return !!this.task;
  }
  get needed() {
    const { edit, sourceKey } = this.latest;
    return (
      !this.ignored &&
      !!sourceKey &&
      !!edit &&
      edit.revision !== this.last &&
      (edit.revision !== 0 || (!!edit.project && edit.dirty))
    );
  }
  async discarded(entry: DraftEntry) {
    if (
      this.latest.sourceKey &&
      (await (this.key ??= draftKey(this.latest.sourceKey))) === entry.key
    ) {
      this.stamp = undefined;
      this.last = this.latest.edit?.revision;
    }
  }
  flush() {
    if (this.task) return this.task;
    if (!this.needed) return Promise.resolve(true);
    this.task = this.drain().finally(() => {
      this.task = undefined;
    });
    return this.task;
  }
  private async drain(): Promise<boolean> {
    while (this.needed) {
      const { edit, name, sourceKey } = this.latest;
      if (!edit) return true;
      const { token, revision } = edit;
      try {
        const key = await (this.key ??= draftKey(sourceKey));
        if (this.ignored) return false;
        const result = await invoke<DraftEntry>('save_draft', {
          token,
          revision,
          key,
          name: draftName(name),
          expected: this.stamp,
        });
        if (this.ignored) return false;
        if (!valid(result) || result.key !== key || result.revision !== revision)
          throw Error('草稿回执与当前工程不符');
        this.stamp = result.stamp;
        this.last = result.revision;
        this.onSaved(result);
      } catch (e) {
        if (this.ignored) return false;
        // A quicker second stroke or a camera window change may invalidate
        // the editor token. Coalesce to the latest published revision.
        if (this.latest.edit && this.latest.edit.token !== token) continue;
        this.onError(e);
        return false;
      }
    }
    return !this.ignored;
  }
}
