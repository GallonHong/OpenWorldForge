import { BoxSelect, Undo2, Redo2, Check, X } from 'lucide-react';
import { Foldout, Panel, Property, ToolButton, VectorReadout } from '@owf/ui';
import {
  listToolsForSelection,
  type CommitCheckResult,
  type SelectionOpMode,
  type SelectionSnapshot,
} from '../../../../packages/client/src/multi-selection';
import { SelectionOutlineLegend } from './SelectionOutlineLegend';
import './multi-selection.css';

export interface MultiSelectionPanelProps {
  snapshot: SelectionSnapshot;
  mode: SelectionOpMode;
  nonAirOnly: boolean;
  commitCheck?: CommitCheckResult | null;
  onModeChange: (mode: SelectionOpMode) => void;
  onNonAirOnlyChange: (value: boolean) => void;
  onCancelDrag: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onCheckCommit: () => void;
}

const MODE_LABELS: Record<SelectionOpMode, string> = {
  replace: '替换',
  add: '添加',
  subtract: '减去',
};

export function MultiSelectionPanel({
  snapshot,
  mode,
  nonAirOnly,
  commitCheck,
  onModeChange,
  onNonAirOnlyChange,
  onCancelDrag,
  onUndo,
  onRedo,
  onCheckCommit,
}: MultiSelectionPanelProps) {
  const tools = listToolsForSelection(snapshot);

  return (
    <Panel icon={BoxSelect} label="多选与带孔编辑">
      <div className="ms-panel">
        <div className="ms-status" role="status">
          {snapshot.notice}
        </div>
        <Property label="去重格数">{`${snapshot.totalCells} 格（非空气 ${snapshot.nonAirCells}）`}</Property>
        {snapshot.activeBox && (
          <Property label="活动框最小角">
            <VectorReadout values={[...snapshot.activeBox.min]} />
          </Property>
        )}
        {snapshot.activeBox && (
          <Property label="活动框最大角">
            <VectorReadout values={[...snapshot.activeBox.max]} />
          </Property>
        )}

        <div className="ms-modes" role="group" aria-label="选区布尔模式">
          {(Object.keys(MODE_LABELS) as SelectionOpMode[]).map((m) => (
            <button
              key={m}
              type="button"
              className="ms-chip"
              aria-pressed={mode === m}
              disabled={snapshot.flightBlocked}
              onClick={() => onModeChange(m)}
            >
              {MODE_LABELS[m]}
            </button>
          ))}
        </div>

        <label className="ms-row">
          <input
            type="checkbox"
            checked={nonAirOnly}
            onChange={(e) => onNonAirOnlyChange(e.target.checked)}
          />
          <span>仅非空气</span>
        </label>

        <div className="ms-row">
          <ToolButton icon={Undo2} label="撤销" disabled={!snapshot.canUndo} onClick={onUndo} />
          <ToolButton icon={Redo2} label="重做" disabled={!snapshot.canRedo} onClick={onRedo} />
          <ToolButton
            icon={Check}
            label="预检提交"
            disabled={snapshot.dragActive}
            onClick={onCheckCommit}
          />
          {snapshot.dragActive && (
            <ToolButton icon={X} label="取消拖动" shortcut="Esc" onClick={onCancelDrag} />
          )}
        </div>

        {commitCheck && !commitCheck.ok && (
          <div className="ms-alert" role="alert">
            {commitCheck.message}
          </div>
        )}

        <Foldout label="可用工具表">
          <ul className="ms-list" aria-label="多选可用工具">
            {tools.map((tool) => (
              <li key={tool.id} className="ms-tool" data-disabled={tool.status !== 'supported'}>
                <span>{tool.label}</span>
                <span className="ms-muted">{tool.reason}</span>
              </li>
            ))}
          </ul>
        </Foldout>

        <SelectionOutlineLegend
          pageMasks={snapshot.pageMasks}
          hasHoles={snapshot.hasHoles}
          isDiscontinuous={snapshot.isDiscontinuous}
        />
      </div>
    </Panel>
  );
}
