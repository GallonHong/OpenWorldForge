import { BarChart3 } from 'lucide-react';
import { Foldout, Panel, Property, Select } from '@owf/ui';
import {
  evaluateSuitability,
  SUITABILITY_PRESETS,
  type SuitabilityCandidateInput,
  type SuitabilityWeights,
} from '../../../../packages/client/src/suitability';
import './suitability.css';

export interface SuitabilityWorkbenchProps {
  candidates: readonly SuitabilityCandidateInput[];
  weights: SuitabilityWeights;
  onPresetChange: (presetId: 'warehouse' | 'residence') => void;
}

export function SuitabilityWorkbench({
  candidates,
  weights,
  onPresetChange,
}: SuitabilityWorkbenchProps) {
  const result = evaluateSuitability(candidates, weights);

  return (
    <Panel icon={BarChart3} label="地形适宜性热图与评分（只读）">
      <div className="su-panel">
        <Property label="偏好预设">
          <Select
            icon={BarChart3}
            label="选择偏好预设"
            options={{
              warehouse: SUITABILITY_PRESETS.warehouse.label,
              residence: SUITABILITY_PRESETS.residence.label,
            }}
            value={weights.id === 'residence' ? 'residence' : 'warehouse'}
            onChange={onPresetChange}
          />
        </Property>
        <Property label="当前公式">{`${weights.distanceWeight}·D + ${weights.earthworkWeight}·F（越低越优，只读）`}</Property>
        <Property label="推荐首选">{result.winnerId ?? '无可用候选'}</Property>

        <Foldout label={`可行候选 (${result.ranked.length})`}>
          <ul className="su-list" aria-label="适宜性候选排行">
            {result.ranked.map((c) => (
              <li key={c.id} className="su-card" data-winner={c.id === result.winnerId}>
                <span>{c.label}</span>
                <span className="su-muted">
                  总分 {c.totalScore}（路 {c.distanceCost} + 土 {c.earthworkCost}）
                </span>
              </li>
            ))}
          </ul>
        </Foldout>

        <Foldout label={`排除候选 (${result.excluded.length})`}>
          <ul className="su-list" aria-label="保护排除列表">
            {result.excluded.map((c) => (
              <li key={c.id} className="su-card">
                <span>{c.label}</span>
                <span className="su-muted">{c.excludeReason}</span>
              </li>
            ))}
          </ul>
        </Foldout>
      </div>
    </Panel>
  );
}
