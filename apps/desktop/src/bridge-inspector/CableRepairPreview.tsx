import { Wrench, X } from 'lucide-react';
import { Foldout, ToolButton } from '@owf/ui';
import {
  summarizeDiagnostics,
  type ProfileInspectionResult,
} from '../../../../packages/client/src/bridge-inspector';

export interface CableRepairPreviewProps {
  profile: ProfileInspectionResult;
  onPreviewRepairs: () => void;
  onCancelPreview: () => void;
  hasPreview: boolean;
}

export function CableRepairPreview({
  profile,
  onPreviewRepairs,
  onCancelPreview,
  hasPreview,
}: CableRepairPreviewProps) {
  const counts = summarizeDiagnostics(profile);

  return (
    <Foldout label={`断索 / 悬空吊杆与局部修复（${counts.errors} 处故障）`}>
      <p className="bi-meta">
        错误 {counts.errors} · 警告 {counts.warnings} · 未知证据 {counts.unknowns} · 可取消修复候选{' '}
        {counts.repairs}
      </p>
      <div className="bi-row">
        <ToolButton
          icon={Wrench}
          label="生成修复预览"
          disabled={counts.repairs === 0 || hasPreview}
          onClick={onPreviewRepairs}
        />
        {hasPreview && <ToolButton icon={X} label="取消修复预览" onClick={onCancelPreview} />}
      </div>
      {profile.diagnostics.length > 0 && (
        <ul className="bi-diag-list">
          {profile.diagnostics.map((d, i) => (
            <li key={`${d.kind}-${i}`} data-severity={d.severity}>
              <strong>{d.evidenceStatus === 'unknown' ? '未知' : d.kind}</strong> · (
              {d.coords.join(',')}) — {d.message}
            </li>
          ))}
        </ul>
      )}
    </Foldout>
  );
}
