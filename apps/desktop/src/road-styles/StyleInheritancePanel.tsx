import { useState } from 'react';
import { Lock, RotateCcw, Slash, Unlock } from 'lucide-react';
import { Foldout, SearchField, ToolButton } from '@owf/ui';
import {
  buildInheritanceRows,
  type MaterialRole,
  type StyleResolutionResult,
} from '../../../../packages/client/src/road-styles';

export interface StyleInheritancePanelProps {
  resolution: StyleResolutionResult;
  onToggleLock: (role: MaterialRole) => void;
  onSetExplicitNone: (role: MaterialRole) => void;
  onResetInstance: (role: MaterialRole) => void;
}

export function StyleInheritancePanel({
  resolution,
  onToggleLock,
  onSetExplicitNone,
  onResetInstance,
}: StyleInheritancePanelProps) {
  const [query, setQuery] = useState('');
  const rows = buildInheritanceRows(resolution, query);

  return (
    <Foldout label="参数来源与继承链（7 级优先级）">
      <p className="rs-meta">
        优先级：锁定 &gt; 实例 &gt; 道路 &gt; 街区 &gt; 世界 &gt; 变体 &gt; 母版
      </p>
      <SearchField label="筛选材料用途或来源" value={query} onChange={setQuery} />
      {rows.length === 0 ? (
        <p className="rs-meta">未找到匹配的用途</p>
      ) : (
        <ul className="rs-role-list" aria-label="材料用途继承表">
          {rows.map((row) => (
            <li
              key={row.role}
              className="rs-role-item"
              data-missing={row.missingMaterial}
              data-locked={row.locked}
            >
              <div className="rs-role-head">
                <strong>{row.roleLabel}</strong>
                <span className="rs-badge" data-source={row.locked ? 'locked' : 'normal'}>
                  {row.sourceLabel}
                </span>
              </div>
              <div className="rs-role-value">{row.valueText}</div>
              {row.trailText && <div className="rs-role-trail">{row.trailText}</div>}
              <div className="rs-role-actions">
                <ToolButton
                  compact
                  icon={row.locked ? Lock : Unlock}
                  label={row.locked ? `解锁${row.roleLabel}` : `锁定${row.roleLabel}`}
                  active={row.locked}
                  onClick={() => onToggleLock(row.role)}
                />
                <ToolButton
                  compact
                  icon={Slash}
                  label={`将${row.roleLabel}设为显式无`}
                  active={row.explicitNone}
                  disabled={row.locked}
                  onClick={() => onSetExplicitNone(row.role)}
                />
                <ToolButton
                  compact
                  icon={RotateCcw}
                  label={`恢复${row.roleLabel}默认继承`}
                  disabled={row.locked}
                  onClick={() => onResetInstance(row.role)}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Foldout>
  );
}
