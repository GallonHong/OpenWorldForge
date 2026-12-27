import { useEffect, useState } from 'react';
import { Detachable } from '../../workspace/Detachable';
import type {
  StreetReport,
  StreetRequest,
  DistrictRequest,
} from '../../../../../packages/client/src/district';
import { NodeGraph } from '../../district-graph/NodeGraph';
import '../../district-graph/district-graph.css';

type Props = {
  focusGroups?: (ids: number[]) => void;
  actual?: StreetReport;
  draft: StreetRequest;
  disabled: boolean;
  setDraft: (value: StreetRequest) => void;
  preset: DistrictRequest['preset'];
  setPreset: (p: DistrictRequest['preset']) => void;
};
export function StreetNodes({
  actual,
  draft,
  disabled,
  setDraft,
  preset,
  setPreset,
  focusGroups,
}: Props) {
  const [choice, select] = useState('road_corridor');
  const [open, setOpen] = useState(false);
  const nodes = actual?.nodes;
  const node = nodes?.find((n) => n.nodeId === choice);
  useEffect(() => {
    if (
      !open ||
      !focusGroups ||
      !actual ||
      node?.nodeId !== 'plot_siting' ||
      actual.id !== draft.id
    )
      return;
    focusGroups(actual.shops.map((shop) => shop.group));
    return () => focusGroups([]);
  }, [actual, draft.id, node, focusGroups, open]);
  return (
    <Detachable id="graph-street" title="街道节点蓝图" width={760} height={610}>
      <details className="terrain-item" onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary data-dock-bar>节点蓝图</summary>
        {nodes?.length ? (
          <>
            <NodeGraph nodes={nodes} selected={node} select={select} blocked={new Set()} />
            <p className="terrain-hint">
              最近核对的数据 · 连线沿用已注册的依赖关系。更改参数后再次预览。
            </p>
          </>
        ) : (
          <p className="terrain-hint">
            预览街道或街区后查看地表、选路、铺装、接驳、店铺和植被的实际变化。
          </p>
        )}
        {node?.nodeId === 'terrain_snapshot' && (
          <p className="terrain-hint">
            读取当前工程已加载的地表列，未加载、建筑和保护内容不会当作空地。
          </p>
        )}
        {node?.nodeId === 'bridge_transition' && (
          <p className="terrain-hint">
            锁定商铺入口连接了 {actual?.connectors} 格步道。当前模式只在地表接路。
          </p>
        )}
        {node?.nodeId === 'plot_siting' && (
          <p className="terrain-hint">
            {actual?.shops.length} 家店铺 · 锁定 {draft.locked.length}{' '}
            家。位置锁和手改见上方店铺列表。
          </p>
        )}
        {node?.nodeId === 'road_corridor' && (
          <div className="terrain-btn-row">
            {([1, 3, 5] as const).map((w) => (
              <button
                key={w}
                className="terrain-tool-chip"
                disabled={disabled}
                aria-pressed={w === draft.width}
                onClick={() => setDraft({ ...draft, width: w })}
              >
                路宽 {w}
              </button>
            ))}
          </div>
        )}
        {node?.nodeId === 'paving_style' && (
          <div className="terrain-btn-row">
            {(['modern', 'victorian_harbor'] as const).map((p) => (
              <button
                key={p}
                className="terrain-tool-chip"
                disabled={disabled}
                aria-pressed={p === preset}
                onClick={() => setPreset(p)}
              >
                {p === 'modern' ? '现代铺装' : '石砖铺装'}
              </button>
            ))}
          </div>
        )}
        <label className="terrain-hint">
          <input
            type="checkbox"
            checked={!!draft.preserveTrees}
            disabled={disabled}
            onChange={(e) => setDraft({ ...draft, preserveTrees: e.target.checked })}
          />
          保留所有生成树，遇林地绕行
        </label>
        <p className="terrain-hint">手种树和单独保留的树始终受保护。</p>
      </details>
    </Detachable>
  );
}
