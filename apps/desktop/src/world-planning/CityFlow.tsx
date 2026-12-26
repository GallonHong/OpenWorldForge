import { useState } from 'react';
import {
  Boxes,
  Building2,
  CheckCheck,
  Eye,
  LandPlot,
  Link2,
  MapPinned,
  Network,
  Route,
  Store,
  Unlink,
} from 'lucide-react';
import { ToolButton } from '@owf/ui';
import {
  WorkflowCanvas,
  type WorkflowModel,
  type WorkflowPin,
} from '../graph-canvas/WorkflowCanvas';
import { width, height, type Point } from '../graph-canvas/graph-model';
import { stages, stageDetail, type Stage, type OptionalSource } from './city-workflow';
import type { CityEditor } from './city-edit';
import type { CityPreview } from '@owf/client';

const steps: Record<Stage, { icon: typeof Route; tip: string; x: number; y: number }> = {
  zones: {
    icon: LandPlot,
    tip: '从启用的城镇预留区决定道路与地块的范围。调整当前分区的风格和间距可改变路网。',
    x: 0,
    y: 0,
  },
  routes: {
    icon: MapPinned,
    tip: '手绘路线始终保留。回到地图绘制，或在右侧单独重画、删除。',
    x: 0,
    y: 142,
  },
  automatic: {
    icon: Network,
    tip: '没有主路时自动布网。手绘主路后，可以断开这条线，只修手绘道路。',
    x: 0,
    y: 284,
  },
  network: {
    icon: Route,
    tip: '检查主街、邻里路和小径如何与手绘路线衔接。沿岸有合适的水面时，可设置码头。',
    x: 230,
    y: 142,
  },
  lots: { icon: Boxes, tip: '按临街面宽和进深划地。只有围合的街区可以分出地块。', x: 460, y: 142 },
  assets: {
    icon: Store,
    tip: '断开时停用已绑定的商铺，内置场所由分区的「沿街设施」独立控制。应用前可以重新接回。',
    x: 460,
    y: 284,
  },
  shops: {
    icon: Building2,
    tip: '按入口和地势安排商铺与设施。在地图上点鱼市、酒馆或观景台，可保留位置或指定留空。',
    x: 690,
    y: 142,
  },
  entry: {
    icon: CheckCheck,
    tip: '查看商铺门槛到街道的连接路线。请在地图上核对绿色入口和接路。',
    x: 690,
    y: 0,
  },
};
const ids = Object.keys(stages) as Stage[];
const initial = {
  positions: Object.fromEntries(ids.map((id) => [id, { x: steps[id].x, y: steps[id].y }])),
  groups: [],
};
const channels = { height: '道路', mask: '范围', material: '商铺' };
function flowModel(
  editor: CityEditor,
  positions: Record<string, Point>,
  data?: CityPreview,
): WorkflowModel {
  const { plan } = editor;
  const details = stageDetail(plan, data);
  const model: WorkflowModel = {
    cards: ids.map((id) => ({
      id,
      kind: 'stage-' + id,
      title: stages[id],
      icon: steps[id].icon,
      tip: steps[id].tip,
      detail: <span>{details[id]}</span>,
      muted:
        id === 'automatic'
          ? plan.mode === 'manual'
          : id === 'assets'
            ? !plan.assets.length
            : id === 'routes' && !plan.streets.length,
    })),
    pins: [],
    links: [],
  };
  function pair(
    from: Stage,
    to: Stage,
    type: WorkflowPin['type'],
    at: number,
    paired = true,
    optional = false,
  ) {
    const vertical = from === 'shops';
    const out = { x: vertical ? width / 2 : width, y: vertical ? 0 : height / 2 };
    const input = { x: vertical ? width / 2 : 0, y: vertical ? height : at };
    model.pins.push({
      node: from,
      at: out,
      paired,
      type,
      label: stages[from] + ' 输出',
      locked: !optional,
    });
    model.pins.push({
      node: to,
      target: from,
      at: input,
      paired,
      type,
      label: stages[to] + ' 输入 · ' + stages[from],
      locked: !optional,
    });
    if (!paired) return;
    const a = positions[from]!,
      b = positions[to]!,
      x = a.x + out.x,
      y = a.y + out.y,
      u = b.x + input.x,
      v = b.y + input.y;
    const bend = vertical ? [x, y - 40, u, v + 40] : [x + 44, y, u - 44, v];
    model.links.push({
      from,
      to,
      type,
      dim: false,
      d: 'M' + x + ' ' + y + ' C' + bend.join(' ') + ' ' + u + ' ' + v,
    });
  }
  pair('zones', 'network', 'mask', 16);
  pair('routes', 'network', 'height', height / 2, !!plan.streets.length);
  pair('automatic', 'network', 'height', height - 16, plan.mode !== 'manual', true);
  pair('network', 'lots', 'height', height / 2);
  pair('lots', 'shops', 'mask', 24);
  pair('assets', 'shops', 'material', height - 24, !!plan.assets.length, true);
  pair('shops', 'entry', 'material', 0);
  return model;
}
export function CityFlow({ editor: e }: { editor: CityEditor }) {
  const { stage, plan } = e;
  const [alert, setAlert] = useState('');
  const data = e.trial?.preview?.city ?? (!e.pending ? e.display?.city : undefined);
  const toggle = (key: OptionalSource) => {
    try {
      e.toggle(key);
      setAlert('');
    } catch (err) {
      setAlert(String(err instanceof Error ? err.message : err));
    }
  };
  const selected = stage === 'automatic' || stage === 'assets';
  const connected = stage === 'automatic' ? plan.mode !== 'manual' : !!plan.assets.length;
  return (
    <div className="city-flow mg-workbench" data-stage={stage}>
      <WorkflowCanvas
        label="城市生成流程图"
        revision={plan}
        initial={initial}
        layoutKey="owf.city-flow.layout.v1"
        selected={stage}
        select={(id) => {
          e.setStage(id as Stage);
          setAlert('');
        }}
        names={channels}
        highlight
        model={(positions) => flowModel(e, positions, data)}
        connect={(pin, source) => {
          if (pin.locked || !pin.target || (source && source !== pin.target))
            return { node: pin.node, text: '只能接回对应的输入。灰色连接是必经步骤。' };
          if (!source && !pin.paired)
            return { node: pin.node, text: '先点对应的圆形输出，或在下方选择接入。' };
          if (source && pin.paired) return { node: pin.node, text: '这条线已经接好。' };
          try {
            e.toggle(pin.target as OptionalSource);
          } catch (err) {
            return { node: pin.node, text: err instanceof Error ? err.message : String(err) };
          }
        }}
      />
      <div className="city-step">
        <div className="city-row">
          <strong>{stages[stage]}</strong>
          {selected && (
            <ToolButton
              label={(connected ? '断开' : '接入') + stages[stage]}
              icon={connected ? Unlink : Link2}
              onClick={() => toggle(stage)}
            />
          )}
          <ToolButton label="看阶段地图" icon={Eye} disabled={!data} onClick={e.showStage} />
        </div>
        <p>{steps[stage].tip}</p>
        {alert && (
          <p className="wp-warning" role="alert">
            {alert}
          </p>
        )}
        {e.trial?.error && (
          <p className="wp-warning" role="alert">
            {e.trial.error}
          </p>
        )}
      </div>
    </div>
  );
}
