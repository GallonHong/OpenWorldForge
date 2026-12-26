import { AlertTriangle, ArrowLeftRight, Anchor } from 'lucide-react';
import { Foldout, Property, Select, ToolButton, VectorReadout } from '@owf/ui';
import {
  formatSnapBadge,
  type BridgeSpec,
  type DualEndTransitionMode,
  type SnapEvaluationResult,
} from '../../../../packages/client/src/bridge-inspector';

export interface SocketSnapPanelProps {
  spec: Pick<BridgeSpec, 'north' | 'south' | 'mirrored'>;
  result: SnapEvaluationResult;
  transitionMode: DualEndTransitionMode;
  onTransitionModeChange: (mode: DualEndTransitionMode) => void;
  onToggleMirror: () => void;
}

const TRANSITION_OPTIONS: Record<DualEndTransitionMode, string> = {
  transition: '中段渐变过渡',
  follow_north: '跟随北端',
  follow_south: '跟随南端',
};

export function SocketSnapPanel({
  spec,
  result,
  transitionMode,
  onTransitionModeChange,
  onToggleMirror,
}: SocketSnapPanelProps) {
  return (
    <Foldout label="双端接点标注与吸附候选">
      <div className="bi-status" data-ok={result.ok} role="status">
        {formatSnapBadge(result)}
      </div>

      <div className="bi-row">
        <ToolButton
          icon={ArrowLeftRight}
          label={spec.mirrored ? '取消 X 镜像' : 'X 轴镜像'}
          active={Boolean(spec.mirrored)}
          onClick={onToggleMirror}
        />
        <Property label="接缝过渡">
          <Select
            icon={Anchor}
            label="两端过渡方式"
            options={TRANSITION_OPTIONS}
            value={transitionMode}
            onChange={onTransitionModeChange}
          />
        </Property>
      </div>

      {(['north', 'south'] as const).map((end) => {
        const sock = spec[end];
        const chosen = result.chosen[end];
        return (
          <div key={end} className="bi-card">
            <div className="bi-card-head">
              <strong>{end === 'north' ? '北端 (-Z)' : '南端 (+Z)'}</strong>
              <span className="bi-meta">
                宽 {sock.leftSidewalk}+{sock.carriageway}+{sock.rightSidewalk} · 引道{' '}
                {sock.approachLength} 格
              </span>
            </div>
            <Property label="接点坐标">
              <VectorReadout values={sock.position} />
            </Property>
            <Property label="外法线">
              <VectorReadout values={sock.outwardNormal} />
            </Property>
            <Property label="吸附结果">{chosen ? chosen.id : '未吸附'}</Property>
          </div>
        );
      })}

      {result.issues.length > 0 && (
        <ul className="bi-alerts" role="alert">
          {result.issues.map((issue, idx) => (
            <li key={`${issue.code}-${issue.endpoint}-${idx}`}>
              <AlertTriangle size={14} aria-hidden="true" />
              <span>
                [{issue.endpoint}] {issue.message}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Foldout>
  );
}
