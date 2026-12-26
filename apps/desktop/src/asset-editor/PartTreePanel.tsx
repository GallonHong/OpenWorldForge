import { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Layers,
  Lock,
  ShieldAlert,
  Sparkles,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { Panel, SearchField, ToolButton } from '@owf/ui';
import {
  PART_ROLE_LABELS,
  buildPartTree,
  type PartLockState,
  type PartOverrideState,
  type PartTreeNode,
  type SmartPartAnnotation,
} from '../../../../packages/client/src/asset-editor';

export interface PartTreePanelProps {
  parts: readonly SmartPartAnnotation[];
  selectedPartId?: string;
  locks?: Readonly<Record<string, PartLockState>>;
  overrides?: Readonly<Record<string, PartOverrideState>>;
  onSelectPart: (partId: string) => void;
  onToggleLock?: (partId: string) => void;
  onConfirmSuggestion?: (partId: string) => void;
  onRejectSuggestion?: (partId: string) => void;
  onDeletePart?: (partId: string) => void;
}

function TreeBranch({
  node,
  selectedPartId,
  locks,
  overrides,
  collapsed,
  filter,
  onToggleCollapse,
  onSelectPart,
  onToggleLock,
  onConfirmSuggestion,
  onRejectSuggestion,
  onDeletePart,
}: {
  node: PartTreeNode;
  selectedPartId?: string;
  locks?: Readonly<Record<string, PartLockState>>;
  overrides?: Readonly<Record<string, PartOverrideState>>;
  collapsed: ReadonlySet<string>;
  filter: string;
  onToggleCollapse: (partId: string) => void;
  onSelectPart: (partId: string) => void;
  onToggleLock?: (partId: string) => void;
  onConfirmSuggestion?: (partId: string) => void;
  onRejectSuggestion?: (partId: string) => void;
  onDeletePart?: (partId: string) => void;
}) {
  const { part, depth, children } = node;
  const isOpen = !collapsed.has(part.id) || filter.length > 0;
  const isSelected = part.id === selectedPartId;
  const isLocked = Boolean(locks?.[part.id]?.locked);
  const hasOverride = Boolean(overrides?.[part.id]);
  const isUnconfirmed = !part.confirmed;
  const matchesSelf =
    !filter ||
    part.name.toLowerCase().includes(filter) ||
    PART_ROLE_LABELS[part.role].includes(filter) ||
    part.id.toLowerCase().includes(filter);

  const visibleChildren = children.filter((child) => {
    if (!filter) return true;
    const check = (n: PartTreeNode): boolean =>
      n.part.name.toLowerCase().includes(filter) ||
      PART_ROLE_LABELS[n.part.role].includes(filter) ||
      n.part.id.toLowerCase().includes(filter) ||
      n.children.some(check);
    return check(child);
  });

  if (!matchesSelf && visibleChildren.length === 0) return null;

  return (
    <>
      <div
        className={`ae-tree-row${isSelected ? ' selected' : ''}${isUnconfirmed ? ' unconfirmed' : ''}`}
        style={{ paddingLeft: `${8 + depth * 14}px` }}
      >
        {children.length > 0 ? (
          <ToolButton
            compact
            icon={isOpen ? ChevronDown : ChevronRight}
            label={isOpen ? `折叠 ${part.name}` : `展开 ${part.name}`}
            aria-expanded={isOpen}
            onClick={() => onToggleCollapse(part.id)}
          />
        ) : (
          <span className="ae-tree-spacer" aria-hidden="true" />
        )}
        <button
          type="button"
          className="ae-tree-name"
          aria-pressed={isSelected}
          onClick={() => onSelectPart(part.id)}
          title={`${part.name} (${part.id})`}
        >
          <span className={`ae-role-badge role-${part.role}`}>{PART_ROLE_LABELS[part.role]}</span>
          <span className="ae-part-title">{part.name}</span>
          {part.protectedVolume && (
            <ShieldAlert size={13} className="ae-icon-protected" aria-label="保留体积" />
          )}
          {hasOverride && <span className="ae-tag-override">覆盖</span>}
          {isUnconfirmed && (
            <span className="ae-tag-low" title="低置信候选：未经确认不参与升级">
              <Sparkles size={11} />
              待确认
            </span>
          )}
        </button>
        <div className="ae-tree-actions">
          {isUnconfirmed && onConfirmSuggestion && (
            <ToolButton
              compact
              icon={Check}
              label={`确认标注 ${part.name}`}
              onClick={() => onConfirmSuggestion(part.id)}
            />
          )}
          {isUnconfirmed && onRejectSuggestion && (
            <ToolButton
              compact
              icon={X}
              label={`驳回建议 ${part.name}`}
              onClick={() => onRejectSuggestion(part.id)}
            />
          )}
          {!isUnconfirmed && onToggleLock && (
            <ToolButton
              compact
              icon={isLocked ? Lock : Unlock}
              active={isLocked}
              label={`${isLocked ? '解锁' : '锁定'} ${part.name}`}
              onClick={() => onToggleLock(part.id)}
            />
          )}
          {onDeletePart && part.id !== 'bridge-root' && (
            <ToolButton
              compact
              icon={Trash2}
              label={`删除标注 ${part.name}`}
              onClick={() => onDeletePart(part.id)}
            />
          )}
        </div>
      </div>
      {isOpen &&
        visibleChildren.map((child) => (
          <TreeBranch
            key={child.part.id}
            node={child}
            selectedPartId={selectedPartId}
            locks={locks}
            overrides={overrides}
            collapsed={collapsed}
            filter={filter}
            onToggleCollapse={onToggleCollapse}
            onSelectPart={onSelectPart}
            onToggleLock={onToggleLock}
            onConfirmSuggestion={onConfirmSuggestion}
            onRejectSuggestion={onRejectSuggestion}
            onDeletePart={onDeletePart}
          />
        ))}
    </>
  );
}

/**
 * Hierarchical smart-asset component tree (`构件树`).
 * Displays roles (`道路/屋顶/路灯/保留体积`), lock state, override markers, and unconfirmed suggestions.
 */
export function PartTreePanel({
  parts,
  selectedPartId,
  locks,
  overrides,
  onSelectPart,
  onToggleLock,
  onConfirmSuggestion,
  onRejectSuggestion,
  onDeletePart,
}: PartTreePanelProps) {
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const filter = query.trim().toLowerCase();
  const tree = buildPartTree(parts);

  function toggleCollapse(partId: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(partId)) next.delete(partId);
      else next.add(partId);
      return next;
    });
  }

  return (
    <Panel label="构件树" icon={Layers}>
      <div className="ae-filter-row">
        <SearchField label="搜索构件名称或类型" value={query} onChange={setQuery} />
      </div>
      <div className="ae-tree" role="tree" aria-label="智能资产构件树">
        {tree.length === 0 ? (
          <p className="ae-empty">暂无构件标注，请在下方框选添加道路、屋顶、路灯或保留体积。</p>
        ) : (
          tree.map((node) => (
            <TreeBranch
              key={node.part.id}
              node={node}
              selectedPartId={selectedPartId}
              locks={locks}
              overrides={overrides}
              collapsed={collapsed}
              filter={filter}
              onToggleCollapse={toggleCollapse}
              onSelectPart={onSelectPart}
              onToggleLock={onToggleLock}
              onConfirmSuggestion={onConfirmSuggestion}
              onRejectSuggestion={onRejectSuggestion}
              onDeletePart={onDeletePart}
            />
          ))
        )}
      </div>
      <div className="ae-footer-meta" role="status">
        <span>共 {parts.length} 个构件</span>
        <span>
          已确认 {parts.filter((p) => p.confirmed).length} · 待确认{' '}
          {parts.filter((p) => !p.confirmed).length}
        </span>
      </div>
    </Panel>
  );
}
