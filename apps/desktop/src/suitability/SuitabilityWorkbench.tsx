import { useState } from 'react';
import { Building2, House, Equal, LocateFixed, RefreshCw } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import {
  MAX_RULE_WEIGHT,
  SUITABILITY_PRESETS,
  type SuitabilityCandidateInput,
  type SuitabilityWeights,
  type SuitabilityEvaluationResult,
  type TerrainFactSnapshot,
  type TerrainFactCell,
  type Point2,
  type Point3,
  type ScoredCandidate,
} from '../../../../packages/client/src/suitability';
import { TerrainHeatmap } from './TerrainHeatmap';
import './suitability.css';

export type SuitabilityCell = TerrainFactCell & {
  distanceToWater?: number | null;
  relief?: number | null;
  cost?: number | null;
};
const reasons = {
  protected_conflict: '涉及保护区',
  invalid_spatial_fact: '空间事实无效',
  unknown_column: '缺少地表列',
  outside_range: '超出有效范围',
  water: '与水域冲突',
  earthwork_limit: '超出挖填预算',
};
export type ReportCandidate = Omit<ScoredCandidate, 'excludeCode'> & {
  excludeCode?: keyof typeof reasons;
};
function rejection(c: ReportCandidate) {
  const label = c.excludeCode ? reasons[c.excludeCode] : undefined;
  return [label, c.excludeReason].filter(Boolean).join(' · ') || '未通过资格校验';
}
export interface SuitabilityReport {
  facts: Omit<TerrainFactSnapshot, 'cells'> & { cells: readonly SuitabilityCell[] };
  result: Omit<SuitabilityEvaluationResult, 'ranked' | 'excluded'> & {
    ranked: readonly ReportCandidate[];
    excluded: readonly ReportCandidate[];
  };
  candidates: readonly SuitabilityCandidateInput[];
  seed: number;
  source?: string;
}
export interface SuitabilityWorkbenchProps {
  report: SuitabilityReport | null;
  weights: SuitabilityWeights;
  onWeightsChange: (weights: SuitabilityWeights) => void;
  busy: boolean;
  error?: string;
  onFocus?: (at: Point3) => void;
}

const comparison: SuitabilityWeights = {
  id: 'custom',
  label: '平分对照',
  distanceWeight: 6,
  earthworkWeight: 2,
};
const weightKey = (w: SuitabilityWeights) => w.distanceWeight + ',' + w.earthworkWeight;
const valid = (s: string) => /^\d+$/.test(s) && Number(s) <= MAX_RULE_WEIGHT;
function Weights({
  weights,
  onWeightsChange,
  busy,
}: Pick<SuitabilityWorkbenchProps, 'weights' | 'onWeightsChange' | 'busy'>) {
  const [distance, setDistance] = useState(String(weights.distanceWeight));
  const [earth, setEarth] = useState(String(weights.earthworkWeight));
  const ready = valid(distance) && valid(earth);
  const change = (w: SuitabilityWeights) => {
    setDistance(String(w.distanceWeight));
    setEarth(String(w.earthworkWeight));
    onWeightsChange(w);
  };
  return (
    <>
      <div className="su-toolbar su-row">
        <div className="su-row" role="group" aria-label="选址偏好">
          <ToolButton
            icon={Building2}
            label="仓库"
            shortcut="3D + 2F"
            active={weightKey(weights) === '3,2'}
            disabled={busy}
            onClick={() => change(SUITABILITY_PRESETS.warehouse)}
          />
          <ToolButton
            icon={House}
            label="住宅"
            shortcut="8D + 2F"
            active={weightKey(weights) === '8,2'}
            disabled={busy}
            onClick={() => change(SUITABILITY_PRESETS.residence)}
          />
          <ToolButton
            icon={Equal}
            label="平分对照"
            shortcut="6D + 2F"
            active={weightKey(weights) === '6,2'}
            disabled={busy}
            onClick={() => change(comparison)}
          />
        </div>
        <form
          className="su-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !busy)
              change({
                id: 'custom',
                label: '自定义',
                distanceWeight: Number(distance),
                earthworkWeight: Number(earth),
              });
          }}
        >
          <label>
            接路 D
            <input
              inputMode="numeric"
              aria-label="接路权重 D"
              value={distance}
              aria-invalid={!valid(distance)}
              onChange={(e) => setDistance(e.target.value)}
              disabled={busy}
            />
          </label>
          <label>
            挖填 F
            <input
              inputMode="numeric"
              aria-label="挖填权重 F"
              value={earth}
              aria-invalid={!valid(earth)}
              onChange={(e) => setEarth(e.target.value)}
              disabled={busy}
            />
          </label>
          <button type="submit" disabled={!ready || busy}>
            <RefreshCw aria-hidden="true" />
            重新评分
          </button>
        </form>
      </div>
      {!ready && (
        <div role="alert" className="su-alert su-message">
          权重须为 0 到 {MAX_RULE_WEIGHT} 的整数。下方仍显示上次评分。
        </div>
      )}
    </>
  );
}

function difference(delta: number) {
  if (delta === 0) return '相同';
  return (delta < 0 ? '少' : '多') + Number(Math.abs(delta).toFixed(3)) + ' 格';
}

function Evidence({
  candidate,
  input,
  alternative,
  weights,
  onFocus,
}: {
  candidate: ReportCandidate;
  input?: SuitabilityCandidateInput;
  alternative?: SuitabilityCandidateInput;
  weights: SuitabilityWeights;
  onFocus?: SuitabilityWorkbenchProps['onFocus'];
}) {
  const { anchor, eligible, conflictCoords } = candidate;
  const focus = conflictCoords[0] ?? anchor;
  return (
    <div className="su-evidence">
      <div className="su-row">
        <strong>{candidate.id} · 依据</strong>
        {onFocus && focus?.length === 3 && focus.every(Number.isSafeInteger) && (
          <ToolButton
            icon={LocateFixed}
            label={conflictCoords.length ? '定位冲突' : '定位三维'}
            onClick={() => onFocus(focus)}
          />
        )}
      </div>
      <div>锚点 [{anchor.join(', ')}]</div>
      {input && eligible && (
        <>
          <div>
            接路 D {input.distanceToRoad} 格 × {weights.distanceWeight} = {candidate.distanceCost}
          </div>
          <div>
            挖填 F {input.earthworkCells} 格 × {weights.earthworkWeight} = {candidate.earthworkCost}
          </div>
        </>
      )}
      {eligible && input && alternative && (
        <div className="su-compare">
          与 {alternative.id} 相比，接路
          {difference(input.distanceToRoad - alternative.distanceToRoad)}，挖填
          {difference(input.earthworkCells - alternative.earthworkCells)}。
        </div>
      )}
      {!eligible && <div className="su-alert">{rejection(candidate)}</div>}
      {conflictCoords.length > 0 && (
        <details>
          <summary>冲突坐标 · {conflictCoords.length} 处</summary>
          {conflictCoords.map((c, i) => (
            <div key={i}>[{c.join(', ')}]</div>
          ))}
        </details>
      )}
    </div>
  );
}

function Analysis({
  report,
  onFocus,
}: {
  report: SuitabilityReport;
  onFocus?: SuitabilityWorkbenchProps['onFocus'];
}) {
  const { facts, result, candidates } = report;
  const { ranked, excluded, winnerId, weights } = result;
  const [selected, setSelected] = useState<string | null>(null);
  const [point, setPoint] = useState<Point2 | null>(null);
  const all = [...ranked, ...excluded];
  const candidate =
    all.find((c) => c.id === selected) ?? all.find((c) => c.id === winnerId) ?? all[0];
  const anchor = candidate?.anchor;
  const other = ranked.find((c) => c.id !== candidate?.id);
  const chosen: Point2 = point ?? (anchor ? [anchor[0], anchor[2]] : facts.validRange.min);
  function choose(c: ReportCandidate) {
    setSelected(c.id);
    setPoint(null);
  }
  function row(c: ReportCandidate) {
    return (
      <li key={c.id}>
        <button
          type="button"
          className="su-card"
          aria-pressed={candidate?.id === c.id}
          onClick={() => choose(c)}
        >
          <span className="su-label">
            <strong>{c.label}</strong>
            <span>{c.id === winnerId ? '推荐' : c.eligible ? '备选' : '排除'}</span>
          </span>
          {c.eligible ? (
            <span className="su-score">
              <b>总分 {c.totalScore}</b>
              <span>
                接路 {c.distanceCost} + 挖填 {c.earthworkCost}
              </span>
            </span>
          ) : (
            <span className="su-alert">{rejection(c)}</span>
          )}
        </button>
      </li>
    );
  }
  return (
    <>
      <div className="su-body">
        <TerrainHeatmap
          facts={facts}
          candidates={all}
          selected={chosen}
          onSelect={(p) => {
            setPoint(p);
            const match = all.find((c) => c.anchor[0] === p[0] && c.anchor[2] === p[1]);
            if (match) setSelected(match.id);
          }}
        />
        <section className="su-inspector" aria-label="选址依据">
          <div className="su-heading">
            <strong>推荐首选　{winnerId ?? '无可用候选'}</strong>
            <span>
              {weights.distanceWeight}D + {weights.earthworkWeight}F · 越低越优
            </span>
          </div>
          {ranked.length > 1 && ranked[0]!.totalScore === ranked[1]!.totalScore && (
            <div className="su-tie">首位同分，按稳定 ID 升序取 {winnerId}。</div>
          )}
          <ol className="su-list" aria-label="适宜性候选排行">
            {ranked.map(row)}
          </ol>
          <ol className="su-list" aria-label="排除候选">
            {excluded.map(row)}
          </ol>
          {!candidate ? (
            <div className="su-muted">当前范围没有候选，请检查输入范围和地表数据。</div>
          ) : (
            <Evidence
              key={candidate.id}
              candidate={candidate}
              input={candidates.find((c) => c.id === candidate.id)}
              alternative={candidates.find((c) => c.id === other?.id)}
              weights={weights}
              onFocus={onFocus}
            />
          )}
        </section>
      </div>
      <div className="su-meta su-row">
        <span title={report.source}>
          {report.source ?? '地形快照'}
          {report.seed !== 0 ? ' · 种子 ' + report.seed : ''}
        </span>
        <span>世界 X/Z · 版本 {facts.snapshotVersion} · 只读分析</span>
      </div>
    </>
  );
}

export function SuitabilityWorkbench({
  report,
  weights,
  onWeightsChange,
  busy,
  error,
  onFocus,
}: SuitabilityWorkbenchProps) {
  const reason = error || report?.result.error;
  const stale = !!report && weightKey(weights) !== weightKey(report.result.weights);
  return (
    <div className="su-panel" aria-busy={busy}>
      <Weights
        key={weightKey(weights)}
        weights={weights}
        onWeightsChange={onWeightsChange}
        busy={busy}
      />
      {reason ? (
        <div className="su-alert su-message" role="alert">
          {reason}
        </div>
      ) : null}
      {busy || stale || !report || !report.result.ok || reason ? (
        <div role="status" className="su-placeholder">
          {busy
            ? '正在读取地形并核对候选…'
            : stale
              ? '当前权重的评分尚未返回。'
              : '暂无有效报告，请检查地形范围与候选。'}
        </div>
      ) : (
        <Analysis
          key={[report.source, report.seed, report.facts.snapshotVersion, weightKey(weights)].join(
            '/',
          )}
          report={report}
          onFocus={onFocus}
        />
      )}
    </div>
  );
}
