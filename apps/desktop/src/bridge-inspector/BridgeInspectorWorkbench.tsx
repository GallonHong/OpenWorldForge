import { useMemo, useState } from 'react';
import { Construction } from 'lucide-react';
import { Panel, Property, Select } from '@owf/ui';
import {
  AMBIGUOUS_SNAP_CANDIDATES,
  buildSyntheticCableSample,
  evaluateBridgeSnap,
  inspectBridgeProfile,
  mirrorBridgeSockets,
  SMART_BRIDGE_SPEC,
  VALID_SNAP_CANDIDATES,
  type DualEndTransitionMode,
} from '../../../../packages/client/src/bridge-inspector';
import { CableRepairPreview } from './CableRepairPreview';
import { CrossProfileInspector } from './CrossProfileInspector';
import { SocketSnapPanel } from './SocketSnapPanel';
import './bridge-inspector.css';

type ScenarioKey = 'valid' | 'short_locked' | 'ambiguous' | 'unknown_water';

export function createBridgeInspectorDemo() {
  return buildSyntheticCableSample();
}

export function BridgeInspectorWorkbench() {
  const [scenario, setScenario] = useState<ScenarioKey>('valid');
  const [mirrored, setMirrored] = useState(false);
  const [transitionMode, setTransitionMode] = useState<DualEndTransitionMode>('transition');
  const [hasPreview, setHasPreview] = useState(false);

  const sample = useMemo(() => createBridgeInspectorDemo(), []);

  const spec = useMemo(() => {
    const base =
      scenario === 'short_locked'
        ? {
            ...SMART_BRIDGE_SPEC,
            north: { ...SMART_BRIDGE_SPEC.north, approachLength: 4 },
            towerLocked: true,
          }
        : SMART_BRIDGE_SPEC;
    return mirrored ? mirrorBridgeSockets(base, 'x') : base;
  }, [scenario, mirrored]);

  const snapResult = useMemo(() => {
    const candidates = scenario === 'ambiguous' ? AMBIGUOUS_SNAP_CANDIDATES : VALID_SNAP_CANDIDATES;
    return evaluateBridgeSnap(spec, candidates, {
      underBridgeWaterbedKnown: scenario !== 'unknown_water',
      observedMinAirClearance: scenario === 'unknown_water' ? null : 7,
      transitionMode,
      rawSeamLampCount: 4,
    });
  }, [spec, scenario, transitionMode]);

  const profile = useMemo(
    () =>
      inspectBridgeProfile(sample.blocks, spec, {
        expectedCableLine: sample.expectedCableLine,
        expectedSuspenders: sample.expectedSuspenders,
      }),
    [sample, spec],
  );

  return (
    <Panel icon={Construction} label="自适应桥梁接点与净空（P1-19）">
      <Property label="场景">
        <Select
          icon={Construction}
          label="选择桥梁校验场景"
          options={{
            valid: '标准吸附（净空 7）',
            short_locked: '短引道 + 锁定塔座',
            ambiguous: '北端多个等价候选',
            unknown_water: '桥下水面/水底未知',
          }}
          value={scenario}
          onChange={(v) => {
            setScenario(v);
            setHasPreview(false);
          }}
        />
      </Property>
      <SocketSnapPanel
        spec={spec}
        result={snapResult}
        transitionMode={transitionMode}
        onTransitionModeChange={setTransitionMode}
        onToggleMirror={() => setMirrored((v) => !v)}
      />
      <CrossProfileInspector profile={profile} />
      <CableRepairPreview
        profile={profile}
        hasPreview={hasPreview}
        onPreviewRepairs={() => setHasPreview(true)}
        onCancelPreview={() => setHasPreview(false)}
      />
    </Panel>
  );
}
