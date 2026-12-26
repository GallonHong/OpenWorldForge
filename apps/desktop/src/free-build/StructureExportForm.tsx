import { useState } from 'react';
import { FileOutput } from 'lucide-react';
import type { Selection, Platform } from '@owf/client';
import { sizeOf } from '../EditPanel';
import './free-build.css';

type Source = 'project' | 'selection';
export interface StructureExportFormProps {
  project: Selection;
  selection: Selection | null;
  platform: Platform;
  version: string;
  hasHoles: boolean;
  hasUnloaded?: boolean;
  busy: boolean;
  error?: string;
  onExport: (source: Source, addToLibrary: boolean) => void;
  onCancel: () => void;
}

const limits = { java: [512, 512, 512], bedrock: [64, 384, 64] };
const formats = { java: '.schem', bedrock: '.mcstructure' };
const maxCells = 1_000_000;

function rejection(props: StructureExportFormProps, source: Source, box: Selection | null) {
  if (source === 'selection' && props.hasHoles)
    return '选区含孔洞或未选中的间隙。请重新框选完整长方体。';
  if (!box) return '请先框选一块完整区域，或改用整个工程。';
  if (props.hasUnloaded) return '范围内有未加载的格子，请先加载或缩小范围。';
  const size = sizeOf(box);
  if (size.some((n) => !Number.isSafeInteger(n) || n < 1)) return '范围无效，请重新框选。';
  if (box.min.some((v, i) => v < props.project.min[i]! || box.max[i]! > props.project.max[i]!))
    return '选区越出工程边界，请在可写范围内重新框选。';
  const axes = limits[props.platform];
  if (size.some((n, i) => n > axes[i]!))
    return '结构尺寸超过 ' + axes.join(' × ') + ' 的上限，请缩小选区。';
  if (size.reduce((a, b) => a * b, 1) > maxCells) return '结构体积超过 1,000,000 格，请缩小选区。';
  return '';
}

export function StructureExportForm(props: StructureExportFormProps) {
  const { project, selection, platform, version, busy, error, onExport, onCancel } = props;
  const [source, setSource] = useState<Source>(
    selection || props.hasHoles ? 'selection' : 'project',
  );
  const [add, setAdd] = useState(false);
  const box = source === 'selection' ? selection : project;
  const size = box ? sizeOf(box) : null;
  const reason = rejection(props, source, box);
  return (
    <form
      className="fb-export"
      onSubmit={(event) => {
        event.preventDefault();
        if (!reason && !busy) onExport(source, add);
      }}
    >
      <fieldset disabled={busy}>
        <legend>导出范围</legend>
        <div className="fb-sources">
          {(['project', 'selection'] as const).map((mode) => {
            const label = mode === 'project' ? '整个工程' : '当前选区';
            return (
              <label
                key={mode}
                title={mode === 'selection' && !selection ? '请先框选完整区域' : label}
              >
                <input
                  type="radio"
                  name="structure-source"
                  value={mode}
                  checked={source === mode}
                  disabled={mode === 'selection' && !selection}
                  onChange={() => setSource(mode)}
                />
                {label}
              </label>
            );
          })}
        </div>
        <dl>
          <dt>尺寸 X × Y × Z</dt>
          <dd>{size ? size.join(' × ') + ' 格' : '—'}</dd>
          <dt>锚点 · 最小角</dt>
          <dd>{box ? '[' + box.min.join(', ') + ']' : '—'}</dd>
          <dt>目标格式</dt>
          <dd>
            {platform === 'java' ? 'Java 版' : '基岩版'} {version} ·{' '}
            <strong>{formats[platform]}</strong>
          </dd>
        </dl>
        <div className="fb-explanation">
          显式空气会写入结构，放置时可清空对应位置。未加载格和选区孔洞不会补成空气。仅支持同版导出，不能跨版转换。
        </div>
        <label className="fb-library">
          <input type="checkbox" checked={add} onChange={(e) => setAdd(e.target.checked)} />
          同时加入本地素材库
        </label>
      </fieldset>
      {(reason || error) && (
        <div className="fb-error" role="alert">
          {reason || error}
        </div>
      )}
      <div className="fb-actions">
        <span>另存结构副本，工程保存状态不变。</span>
        <button type="button" disabled={busy} onClick={onCancel}>
          取消
        </button>
        <button type="submit" disabled={busy || !!reason}>
          <FileOutput aria-hidden="true" />
          确认导出
        </button>
      </div>
    </form>
  );
}
