import { Hammer, RotateCw, Undo2 } from 'lucide-react';
import { Foldout, Panel, Property, ToolButton } from '@owf/ui';
import type { DualPlatformExportReport } from '../../../../packages/client/src/free-build';
import './free-build.css';

export interface FreeBuildWorkbenchProps {
  activeSlot: number;
  activeMaterialLabel: string;
  pendingCount: number;
  exportReport: DualPlatformExportReport | null;
  onSelectSlot: (slot: number) => void;
  onRotateY: () => void;
  onUndo: () => void;
}

export function FreeBuildWorkbench({
  activeSlot,
  activeMaterialLabel,
  pendingCount,
  exportReport,
  onSelectSlot,
  onRotateY,
  onUndo,
}: FreeBuildWorkbenchProps) {
  return (
    <Panel icon={Hammer} label="自由建造与结构导出">
      <div className="fb-panel">
        <Property label="当前选材">{activeMaterialLabel}</Property>
        <Property label="本地预览（待宿主确认）">{`${pendingCount} 格`}</Property>
        <Property label="写入状态">
          {pendingCount > 0 ? '未确认预览 · 仅本地候选' : '等待宿主会话确认写入'}
        </Property>
        <div className="fb-hotbar" role="group" aria-label="建造九槽快捷栏">
          {Array.from({ length: 9 }, (_, i) => (
            <button
              key={i}
              type="button"
              className="fb-slot"
              aria-pressed={activeSlot === i}
              onClick={() => onSelectSlot(i)}
            >
              {i + 1}
            </button>
          ))}
        </div>
        <div className="fb-row">
          <ToolButton icon={RotateCw} label="绕 Y 旋转" shortcut="R" onClick={onRotateY} />
          <ToolButton icon={Undo2} label="撤销笔划" shortcut="Ctrl+Z" onClick={onUndo} />
        </div>
        {exportReport && (
          <Foldout label="双平台导出预检">
            <ul className="fb-list" aria-label="Java与基岩导出检查清单">
              {exportReport.checklist.map((row) => (
                <li key={row.item} className="fb-item">
                  <span>{row.item}</span>
                  <span>
                    {row.java} / {row.bedrock}
                  </span>
                </li>
              ))}
            </ul>
          </Foldout>
        )}
      </div>
    </Panel>
  );
}
