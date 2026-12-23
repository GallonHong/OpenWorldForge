import { useState } from 'react';
import { Check, CheckSquare, Map, Undo2, X } from 'lucide-react';
import { Panel, Property, Select, ToolButton } from '@owf/ui';
import {
  buildRiverbendInitialCells,
  buildRiverbendRoadSwitchBatches,
  DistrictScenarioSession,
  type DistrictPreset,
  type EvaluationOrder,
  type TriggerSource,
} from '../../../../packages/client/src/district-scenarios';
import { PartitionDiffPanel } from './PartitionDiffPanel';
import { ProvenanceManifestPanel } from './ProvenanceManifestPanel';
import './district-scenarios.css';

export function createRiverbendDistrictDemo() {
  return new DistrictScenarioSession(buildRiverbendInitialCells());
}

export function DistrictScenarioWorkbench() {
  const [session] = useState(() => createRiverbendDistrictDemo());
  const [, bump] = useState(0);
  const [preset, setPreset] = useState<DistrictPreset>('modern');
  const [order, setOrder] = useState<EvaluationOrder>('forward');
  const [trigger, setTrigger] = useState<TriggerSource>('manual_ui');

  const pending = session.getPending();
  const rev = session.getRevisions();

  return (
    <Panel icon={Map} label="河湾镇街区联动与交付（P1-20）">
      <div className="ds-controls">
        <Property label="工程修订">{`r${rev.projectRevision} / 依赖 r${rev.dependencyRevision}`}</Property>
        <Property label="目标预设">
          <Select
            icon={Map}
            label="目标道路预设"
            options={{ modern: '现代', victorian_harbor: '维多利亚港区' }}
            value={preset}
            onChange={setPreset}
          />
        </Property>
        <Property label="求值顺序">
          <Select
            icon={Map}
            label="分区求值顺序"
            options={{ forward: '正序 (N→S)', reverse: '逆序 (S→N)', whole: '整区一次性' }}
            value={order}
            onChange={setOrder}
          />
        </Property>
        <Property label="触发来源">
          <Select
            icon={Map}
            label="触发入口"
            options={{
              manual_ui: '手工操作',
              procedural_node: '节点求值',
              mcp_request: 'MCP 请求',
            }}
            value={trigger}
            onChange={setTrigger}
          />
        </Property>
        <div className="ds-row">
          <ToolButton
            icon={Map}
            label="生成跨区预览"
            disabled={Boolean(pending)}
            onClick={() => {
              session.stagePreview(buildRiverbendRoadSwitchBatches(preset), {
                maxChangedCells: 4096,
                order,
                trigger,
                preset,
                label: `河湾镇切换为${preset}`,
              });
              bump((v) => v + 1);
            }}
          />
          <ToolButton
            icon={CheckSquare}
            label="确认"
            disabled={!pending || !pending.ok || pending.confirmed}
            onClick={() => {
              session.confirmPreview(pending!.previewId);
              bump((v) => v + 1);
            }}
          />
          <ToolButton
            icon={Check}
            label="提交"
            disabled={!pending || !pending.ok || !pending.confirmed}
            onClick={() => {
              session.commitPreview(pending!.previewId);
              bump((v) => v + 1);
            }}
          />
          <ToolButton
            icon={X}
            label="取消"
            disabled={!pending}
            onClick={() => {
              session.cancelPreview();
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
      </div>

      <PartitionDiffPanel preview={pending} />
      <ProvenanceManifestPanel />
    </Panel>
  );
}
