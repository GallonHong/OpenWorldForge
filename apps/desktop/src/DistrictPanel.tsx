import { Detachable } from './workspace/Detachable';
import { useState } from 'react';
import { Layers, Network } from 'lucide-react';
import { Foldout, ToolButton } from '@owf/ui';
import type { EditAction, VoxelPreview } from '@owf/client';
import { presetRoles } from '../../../packages/client/src/road-styles/resolver';
import { districtView } from '../../../packages/client/src/district';
import type {
  DistrictPreset,
  EvaluationOrder,
} from '../../../packages/client/src/district-scenarios/types';
import { PartitionDiffPanel } from './district-scenarios/PartitionDiffPanel';
import './district-scenarios/district-scenarios.css';

export function DistrictPanel({
  data,
  busy,
  run,
}: {
  data: VoxelPreview;
  busy: boolean;
  run: (a: EditAction) => void;
}) {
  const edit = data.edit!;
  const [preset, select] = useState<DistrictPreset>('modern');
  const [order, partition] = useState<EvaluationOrder>('forward');
  const [budget, limit] = useState(4096);
  const [useRoad, route] = useState(false);
  const sample =
    data.source === 'schem' &&
    data.min.join(',') === '-22,59,-22' &&
    data.max.join(',') === '22,77,22';
  const spec = edit.road?.spec;
  const active = spec && (useRoad || !sample);
  const r = edit.district;
  if (!spec && !sample && !r) return null;
  const preview = r ? districtView(r, edit.token) : null;
  const stage = (node: boolean) => {
    const road = active
      ? { ...spec, layers: { ...spec.layers, road: presetRoles(preset) } }
      : undefined;
    run({
      action: 'district',
      op: {
        project: edit.revision,
        dependencies: edit.revision + 1,
        trigger: node ? 'procedural_node' : 'manual_ui',
        order,
        preset,
        budget,
        road,
      },
    });
  };
  const detachableContent = (
    <Foldout label="街区联动" initial={false}>
      <div className="infra">
        <fieldset disabled={busy || !!edit.pending}>
          {spec && sample && (
            <label>
              <input type="checkbox" checked={useRoad} onChange={(e) => route(e.target.checked)} />
              使用上次应用的道路
            </label>
          )}
          <p className="rs-meta">
            {active ? '当前道路与桥梁，保留构件覆盖' : '河湾镇 · 桥面与南北引道'} · r{edit.revision}
          </p>
          <div className="edit-row">
            <select
              aria-label="街区道路风格"
              value={preset}
              onChange={(e) => select(e.target.value as DistrictPreset)}
            >
              <option value="modern">现代</option>
              <option value="victorian_harbor">维多利亚港区</option>
            </select>
            <select
              aria-label="分区顺序"
              value={order}
              onChange={(e) => partition(e.target.value as EvaluationOrder)}
            >
              <option value="forward">由北向南</option>
              <option value="reverse">由南向北</option>
              <option value="whole">整区</option>
            </select>
          </div>
          <div className="infra-vector">
            <label>
              修改上限
              <input
                type="number"
                aria-label="街区修改上限"
                min={1}
                max={8192}
                value={budget}
                onChange={(e) => limit(Math.max(1, Math.min(8192, Math.trunc(+e.target.value))))}
              />
            </label>
          </div>
          <div className="edit-row">
            <ToolButton icon={Layers} label="预览街区" onClick={() => stage(false)} />
            <ToolButton icon={Network} label="运行道路节点" onClick={() => stage(true)} />
          </div>
        </fieldset>
        {preview && edit.pending > 0 ? (
          <PartitionDiffPanel preview={preview} riverbend={!!r?.riverbend} />
        ) : (
          preview && (
            <p className="rs-summary">
              已应用 · {preview.writes.length} 格 · {preview.canonicalDigest}
            </p>
          )
        )}
      </div>
    </Foldout>
  );
  return (
    <Detachable id="district" title="街区联动">
      {detachableContent}
    </Detachable>
  );
}
