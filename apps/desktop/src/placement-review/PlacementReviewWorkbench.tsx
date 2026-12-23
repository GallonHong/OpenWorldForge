import { Building2, Check, Undo2, X } from 'lucide-react';
import { Foldout, Panel, Property, ToolButton } from '@owf/ui';
import type {
  PlacementCandidate,
  PlacementPlanResult,
} from '../../../../packages/client/src/placement-review';
import './placement-review.css';

export interface PlacementReviewWorkbenchProps {
  plan: PlacementPlanResult;
  selectedId: string | null;
  onSelectCandidate: (c: PlacementCandidate) => void;
  onCommit: () => void;
  onCancel: () => void;
  onUndo: () => void;
}

export function PlacementReviewWorkbench({
  plan,
  selectedId,
  onSelectCandidate,
  onCommit,
  onCancel,
  onUndo,
}: PlacementReviewWorkbenchProps) {
  return (
    <Panel icon={Building2} label="仓库智能放置与接路">
      <div className="pr-panel">
        <Property label="规划状态">{plan.message}</Property>
        {!plan.ok && (
          <div className="pr-alert" role="alert">
            {`${plan.code ?? 'error'}：${plan.message}`}
          </div>
        )}
        {plan.ok && (
          <Foldout label={`可行方案 (${plan.alternatives.length})`}>
            <div className="pr-list" role="group" aria-label="放置候选方案">
              {plan.alternatives.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className="pr-card"
                  aria-pressed={selectedId === c.id}
                  onClick={() => onSelectCandidate(c)}
                >
                  <span>{`${c.id} · 代价 ${c.score}`}</span>
                  <span className="pr-muted">{c.reason}</span>
                </button>
              ))}
            </div>
          </Foldout>
        )}
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          <ToolButton
            icon={Check}
            label="应用方案"
            disabled={!plan.ok || !selectedId}
            onClick={onCommit}
          />
          <ToolButton icon={X} label="取消" onClick={onCancel} />
          <ToolButton icon={Undo2} label="撤销" onClick={onUndo} />
        </div>
      </div>
    </Panel>
  );
}
