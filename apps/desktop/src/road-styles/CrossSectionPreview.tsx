import { ArrowLeftRight, AlertTriangle } from 'lucide-react';
import { Foldout, Property, ToolButton } from '@owf/ui';
import {
  buildCrossSectionSegments,
  formatApproachSequence,
  summarizeCrossSectionStatus,
  type CrossSectionPlanResult,
} from '../../../../packages/client/src/road-styles';

export interface CrossSectionPreviewProps {
  plan: CrossSectionPlanResult;
  onToggleMirror: () => void;
}

export function CrossSectionPreview({ plan, onToggleMirror }: CrossSectionPreviewProps) {
  const outerSegs = buildCrossSectionSegments(plan.outer);
  const innerSegs = buildCrossSectionSegments(plan.interior);

  return (
    <Foldout label="道路横断面与收窄预览">
      <div className="rs-summary" data-ok={plan.ok} role="status">
        {summarizeCrossSectionStatus(plan)}
      </div>

      <div className="rs-row">
        <ToolButton
          icon={ArrowLeftRight}
          label={plan.mirrored ? '取消镜像' : '镜像左右与引道'}
          active={plan.mirrored}
          onClick={onToggleMirror}
        />
        <span className="rs-meta">
          行进轴 {plan.travelAxis} · 中心线偏移 {plan.centerlineShift}
        </span>
      </div>

      <div className="rs-bars">
        <div>
          <div className="rs-bar-title">外侧道路（{plan.outer.reduce((a, b) => a + b, 0)} 格）</div>
          <div className="rs-bar" aria-label="外侧道路横断面">
            {outerSegs.map((seg) => (
              <div
                key={seg.kind}
                className={`rs-seg rs-seg-${seg.kind}`}
                style={{ flexGrow: seg.width }}
                title={seg.label}
              >
                {seg.label}
              </div>
            ))}
          </div>
        </div>
        <div>
          <div className="rs-bar-title">
            桥洞内（{plan.interior.reduce((a, b) => a + b, 0)} 格）
          </div>
          <div className="rs-bar" aria-label="桥洞内横断面">
            {innerSegs.map((seg) => (
              <div
                key={seg.kind}
                className={`rs-seg rs-seg-${seg.kind}`}
                style={{ flexGrow: seg.width }}
                title={seg.label}
              >
                {seg.label}
              </div>
            ))}
          </div>
        </div>
      </div>

      <Property label="桥面覆盖">{`${plan.deckCells} 格 / ${plan.deckPages} 页`}</Property>
      {plan.ok && (
        <Property label="过渡序列">
          {`北 ${formatApproachSequence(plan, 'north_approach')} · 南 ${formatApproachSequence(plan, 'south_approach')}`}
        </Property>
      )}
      <Property label="风格衔接">{plan.styleConflict.summary}</Property>

      {plan.blockedEnds.length > 0 && (
        <ul className="rs-alert-list" role="alert">
          {plan.blockedEnds.map((b) => (
            <li key={b.end}>
              <AlertTriangle size={14} aria-hidden="true" />
              <span>
                {b.reason}
                {b.suggestedFix ? `；建议修正：${b.suggestedFix}` : ''}
                （可调参数：{b.suggestedParams.join('、')}）
              </span>
            </li>
          ))}
        </ul>
      )}
    </Foldout>
  );
}
