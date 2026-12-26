import { Foldout, Property } from '@owf/ui';
import {
  MULTI_SELECTION_KEYMAP,
  type PageSelectionMask,
} from '../../../../packages/client/src/multi-selection';

export interface SelectionOutlineLegendProps {
  pageMasks: readonly PageSelectionMask[];
  keymap?: readonly { input: string; label: string }[];
  hasHoles: boolean;
  isDiscontinuous: boolean;
}

export function SelectionOutlineLegend({
  pageMasks,
  keymap = MULTI_SELECTION_KEYMAP,
  hasHoles,
  isDiscontinuous,
}: SelectionOutlineLegendProps) {
  return (
    <Foldout label={`按页轮廓与键鼠 (${pageMasks.length} 页)`}>
      <Property label="拓扑状态">
        {hasHoles ? '含孔洞' : isDiscontinuous ? '不连续多块' : '连续单块'}
      </Property>
      {pageMasks.length === 0 ? (
        <p className="ms-muted">当前无选中页</p>
      ) : (
        <ul className="ms-list" aria-label="选区页掩码列表">
          {pageMasks.map((mask) => (
            <li key={mask.key} className="ms-tool">
              <span>页 ({mask.key})</span>
              <span className="ms-muted">
                {mask.count} 格（非空气 {mask.nonAirCount}）
              </span>
            </li>
          ))}
        </ul>
      )}
      <ul className="ms-list" aria-label="多选键鼠映射">
        {keymap.map((entry) => (
          <li key={entry.input} className="ms-tool">
            <span>{entry.input}</span>
            <span className="ms-muted">{entry.label}</span>
          </li>
        ))}
      </ul>
    </Foldout>
  );
}
