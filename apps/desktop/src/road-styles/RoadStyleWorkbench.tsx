import { useMemo, useState } from 'react';
import { Check, Palette, Route, Undo2, X } from 'lucide-react';
import { Panel, Property, Select, ToolButton } from '@owf/ui';
import {
  planBridgeCrossSection,
  ROAD_SCENARIOS,
  RoadStyleSession,
  STYLE_PRESET_OPTIONS,
  STYLE_PRESETS,
  type DualEndConflictMode,
  type RoadScenarioId,
  type StylePresetId,
} from '../../../../packages/client/src/road-styles';
import { CrossSectionPreview } from './CrossSectionPreview';
import { StyleInheritancePanel } from './StyleInheritancePanel';
import './road-styles.css';

export function createRoadStyleDemo(scenarioId: RoadScenarioId = 's03_harbor_to_modern') {
  return new RoadStyleSession(ROAD_SCENARIOS[scenarioId].layers);
}

const SCENARIO_OPTIONS: Record<RoadScenarioId, string> = Object.fromEntries(
  Object.values(ROAD_SCENARIOS).map((s) => [s.id, s.label]),
) as Record<RoadScenarioId, string>;

const CONFLICT_OPTIONS: Record<DualEndConflictMode, string> = {
  transition: '中段渐变过渡',
  follow_north: '跟随北端',
  follow_south: '跟随南端',
};

export function RoadStyleWorkbench() {
  const [scenarioId, setScenarioId] = useState<RoadScenarioId>('s03_harbor_to_modern');
  const [session, setSession] = useState(() => createRoadStyleDemo('s03_harbor_to_modern'));
  const [, bump] = useState(0);
  const [preset, setPreset] = useState<StylePresetId>('modern');
  const [mirrored, setMirrored] = useState(false);
  const [conflictMode, setConflictMode] = useState<DualEndConflictMode>('transition');

  const scenario = ROAD_SCENARIOS[scenarioId];
  const resolution = session.resolve();
  const pending = session.getPending();

  const plan = useMemo(
    () =>
      planBridgeCrossSection({
        ...scenario.crossSection,
        mirrored: scenario.crossSection.mirrored ? !mirrored : mirrored,
        conflictMode,
      }),
    [scenario, mirrored, conflictMode],
  );

  function selectScenario(next: RoadScenarioId) {
    setScenarioId(next);
    setSession(createRoadStyleDemo(next));
    setMirrored(false);
    setConflictMode(ROAD_SCENARIOS[next].crossSection.conflictMode ?? 'transition');
    bump((v) => v + 1);
  }

  return (
    <Panel icon={Route} label="世界风格与道路横断面（P1-18）">
      <div className="rs-controls">
        <Property label="场景">
          <Select
            icon={Route}
            label="选择道路场景"
            options={SCENARIO_OPTIONS}
            value={scenarioId}
            onChange={selectScenario}
          />
        </Property>
        <p className="rs-meta">{scenario.description}</p>

        <Property label="道路预设">
          <Select
            icon={Palette}
            label="选择道路预设"
            options={STYLE_PRESET_OPTIONS}
            value={preset}
            onChange={setPreset}
          />
        </Property>
        <div className="rs-row">
          <ToolButton
            icon={Palette}
            label="预览切换道路预设"
            onClick={() => {
              session.previewPresetOnLayer('road', preset);
              bump((v) => v + 1);
            }}
          />
          <ToolButton
            icon={Undo2}
            label="撤销"
            disabled={!session.canUndo()}
            onClick={() => {
              session.undo();
              bump((v) => v + 1);
            }}
          />
        </div>
        <p className="rs-meta">来源：{STYLE_PRESETS[preset].provenance.source}</p>

        {scenario.crossSection.northStyle !== scenario.crossSection.southStyle && (
          <Property label="冲突策略">
            <Select
              icon={Route}
              label="两端风格冲突策略"
              options={CONFLICT_OPTIONS}
              value={conflictMode}
              onChange={setConflictMode}
            />
          </Property>
        )}

        {pending && (
          <div className="rs-pending" role="status">
            <span>
              预览：{pending.label}（{pending.changedRoles.length} 项变化，r{session.getRevision()}
              ）
            </span>
            <div className="rs-row">
              <ToolButton
                icon={Check}
                label="应用"
                onClick={() => {
                  session.commit(pending.id);
                  bump((v) => v + 1);
                }}
              />
              <ToolButton
                icon={X}
                label="取消"
                onClick={() => {
                  session.cancel();
                  bump((v) => v + 1);
                }}
              />
            </div>
          </div>
        )}
      </div>

      <CrossSectionPreview plan={plan} onToggleMirror={() => setMirrored((v) => !v)} />
      <StyleInheritancePanel
        resolution={resolution}
        onToggleLock={(role) => {
          session.previewToggleLock(role);
          bump((v) => v + 1);
        }}
        onSetExplicitNone={(role) => {
          session.previewSetRole('instance', role, 'none');
          bump((v) => v + 1);
        }}
        onResetInstance={(role) => {
          session.previewSetRole('instance', role, undefined);
          bump((v) => v + 1);
        }}
      />
    </Panel>
  );
}
