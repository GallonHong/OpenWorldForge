import { useState } from 'react';
import {
  bridgeProbe,
  type BridgeEvidence as Evidence,
} from '../../../packages/client/src/bridge-probe';
import { ScanLine } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import type { EditAction, Selection, XYZ } from '@owf/client';
import {
  type RoadSpec,
  roadPreset,
  type BridgeJoin,
} from '../../../packages/client/src/road-profile';
import {
  STYLE_PRESET_OPTIONS,
  presetRoles,
  type StylePresetId,
} from '../../../packages/client/src/road-styles';
import type {
  BridgeSocket,
  BridgeSpec,
  ProfileInspectionResult,
  SnapCandidate,
  SnapEvaluationResult,
} from '../../../packages/client/src/bridge-inspector/types';
import { SocketSnapPanel } from './bridge-inspector/SocketSnapPanel';
import { CableRepairPreview } from './bridge-inspector/CableRepairPreview';
import { CrossProfileInspector } from './bridge-inspector/CrossProfileInspector';
import './bridge-inspector/bridge-inspector.css';

type Pair<T> = [T, T];
export function BridgeCheck({
  token,
  spec,
  box,
  update,
  run,
}: {
  token: number;
  spec: RoadSpec;
  box?: Selection | null;
  update: (s: Partial<RoadSpec>) => void;
  run: (a: EditAction) => void;
}) {
  const [cables, withCables] = useState(false);
  const [result, set] = useState<{ key: string; proof?: Evidence; error?: string }>();
  const [checking, wait] = useState(false);
  const link = spec.join;
  const line: Pair<XYZ> | undefined = cables && box ? [box.min, box.max] : undefined;
  const key = JSON.stringify([token, spec, line]);
  const current = result?.key === key ? result : undefined;
  const proof = current?.proof;
  async function inspect() {
    wait(true);
    try {
      const measured = await bridgeProbe(token, spec, line);
      if (measured.token === token) set({ key, proof: measured });
    } catch (e) {
      set({ key, error: String(e) });
    } finally {
      wait(false);
    }
  }
  const change = (v: Partial<BridgeJoin>) => link && update({ join: { ...link, ...v } });
  return (
    <>
      <label>
        <input
          type="checkbox"
          aria-label="桥梁接驳"
          checked={!!link}
          onChange={(e) =>
            update({
              join: e.target.checked
                ? { mode: 'transition', water_y: spec.center[1] - 8, south: presetRoles('modern') }
                : undefined,
            })
          }
        />
        桥梁接驳 · 检查水位与步道
      </label>
      {link && (
        <>
          <div className="infra-vector">
            <label>
              水面 Y
              <input
                type="number"
                aria-label="接驳水位"
                value={link.water_y}
                onChange={(e) => change({ water_y: Math.trunc(Number(e.target.value)) })}
              />
            </label>
            <label>
              南端
              <select
                aria-label="南端道路预设"
                value={roadPreset({ ...spec, layers: { road: link.south } })}
                onChange={(e) => change({ south: presetRoles(e.target.value as StylePresetId) })}
              >
                {Object.entries(STYLE_PRESET_OPTIONS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="rs-meta">
            上方道路预设控制北端。两端高差各限 3 格，桥下保留至少 7 格。预览时会重查。
          </p>
          <label>
            <input
              type="checkbox"
              aria-label="检查选中索段"
              checked={cables}
              onChange={(e) => withCables(e.target.checked)}
            />
            同时检查框选的一根直索
          </label>
          {cables && !line && <small>框选一段平直的铁链或铁栏杆。</small>}
          <ToolButton
            icon={ScanLine}
            label="检查桥头与净空"
            onClick={() => void inspect()}
            disabled={checking || (cables && !line)}
          />
          {current?.error && (
            <div role="alert" className="rs-summary" data-ok="false">
              {current.error}
            </div>
          )}
          {proof && (
            <BridgeMeasurements
              data={proof}
              spec={spec}
              join={link}
              change={change}
              mirror={() =>
                update({
                  mirrored: !spec.mirrored,
                  approaches: [spec.approaches[1], spec.approaches[0]],
                  rise: [spec.rise[1], spec.rise[0]],
                  drift: [spec.drift[1], spec.drift[0]],
                })
              }
              line={line}
              run={run}
            />
          )}
        </>
      )}
    </>
  );
}

function BridgeMeasurements({
  data: d,
  spec: s,
  join,
  change,
  mirror,
  line,
  run,
}: {
  data: Evidence;
  spec: RoadSpec;
  join: BridgeJoin;
  change: (v: Partial<BridgeJoin>) => void;
  mirror: () => void;
  line?: Pair<XYZ>;
  run: (a: EditAction) => void;
}) {
  const socket = (i: 0 | 1): BridgeSocket => {
    const [leftSidewalk, carriageway, rightSidewalk] = d.sections[i];
    return {
      id: i ? 'south' : 'north',
      position: d.sockets[i].at,
      outwardNormal: d.sockets[i].outward,
      landingY: d.landings[i][1],
      approachLength: d.lengths[i],
      leftSidewalk,
      carriageway,
      rightSidewalk,
      styleId: i ? roadPreset({ ...s, layers: { road: join.south } }) : roadPreset(s),
    };
  };
  const north = socket(0),
    south = socket(1);
  const measured: Pick<BridgeSpec, 'north' | 'south' | 'mirrored'> = {
    north,
    south,
    mirrored: s.mirrored,
  };
  const chosen = (end: BridgeSocket): SnapCandidate => ({
    id: `已匹配 · 落脚 Y ${end.landingY}`,
    endpoint: end.id,
    roadPosition: end.position,
    roadOutwardNormal: [0, 0, end.id === 'north' ? 1 : -1],
    landingY: end.landingY,
    groundKnown: true,
    score: 1,
  });
  const result: SnapEvaluationResult = {
    ok: true,
    zeroWrite: true,
    primaryStatus: 'ok',
    chosen: { north: chosen(north), south: chosen(south) },
    transitionMode: join.mode,
    deduplicatedLamps: d.lamps,
    issues: [],
  };
  const profile: ProfileInspectionResult = {
    deckContinuous: d.gaps.length === 0,
    deckGaps: d.gaps,
    walkwayInteriorStatus: 'unknown',
    walkwayRoofSeparateFromInterior: true,
    waterCount: d.water_count,
    minAirClearance: d.clearance,
    unknownWaterColumns: 0,
    playerWalkability: 'unverified_requires_client',
    skippedReserved: [],
    diagnostics: d.repairs.map(([coords]) => ({
      coords,
      kind: line && line[0][1] !== line[1][1] ? 'hanging_suspender' : 'broken_cable',
      severity: 'error',
      evidenceStatus: 'observed',
      message: '两段相同索材之间缺一格',
    })),
    repairCandidates: d.repairs.map(([coord, blockState]) => ({
      coord,
      previous: 'minecraft:air',
      blockState,
      cancellable: true,
      reason: '仅补已知空气中的单格断点',
    })),
  };
  return (
    <>
      <SocketSnapPanel
        spec={measured}
        result={result}
        transitionMode={join.mode}
        onTransitionModeChange={(mode) => change({ mode })}
        onToggleMirror={mirror}
      />
      <CrossProfileInspector profile={profile} />
      {line && (
        <CableRepairPreview
          profile={profile}
          onPreviewRepairs={() => run({ action: 'cableRepair', line })}
          hasPreview={false}
          onCancelPreview={() => run({ action: 'cancel' })}
        />
      )}
    </>
  );
}
