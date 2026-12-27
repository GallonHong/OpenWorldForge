import { useState } from 'react';
import { Dialog } from '@owf/ui';
import type { VoxelInput } from '@owf/client';
export type SaveLocation = { folder: string; name: string };
export function ProjectSave({
  input,
  source,
  busy,
  error,
  onClose,
  onSave,
}: {
  input: VoxelInput;
  source: string;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (v: SaveLocation) => void;
}) {
  const [name, rename] = useState(
    () =>
      input.projectName ||
      Array.from(source.replace(/[<>:"/\\|?*]/g, '_').trim())
        .slice(0, 64)
        .join(''),
  );
  const [folder, place] = useState(input.projectFolder ?? '');
  return (
    <Dialog
      title="保存世界工程"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        className="editor-save"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && name.trim()) onSave({ name: name.trim(), folder: folder.trim() });
        }}
      >
        <label>
          工程名称
          <input required value={name} maxLength={64} onChange={(e) => rename(e.target.value)} />
        </label>
        <label>
          保存到文档中的 OpenWorldForge / Projects
          <input
            value={folder}
            placeholder="子文件夹，可留空"
            maxLength={64}
            onChange={(e) => place(e.target.value)}
          />
        </label>
        <p>工程备份修改区域、附近区块和撤销记录。导出完整世界时需要原存档。</p>
        {error && <p role="alert">{error}</p>}
        <button type="button" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button type="submit" disabled={busy || !name.trim()}>
          {busy ? '正在保存…' : '保存工程'}
        </button>
      </form>
    </Dialog>
  );
}
