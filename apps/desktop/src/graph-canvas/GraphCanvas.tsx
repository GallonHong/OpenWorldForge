import { WorkflowCanvas } from './WorkflowCanvas';
import {
  ArrowDownToLine,
  Mountain,
  Shovel,
  MountainSnow,
  Shuffle,
  Blend,
  Contrast,
  Scan,
  ListFilter,
  Palette,
} from 'lucide-react';

import { surfaceMaterials, type MaterialGraph } from '@owf/client';
import { BlockIcon } from '../BlockArtwork';
import { graphIssue, graphMessage } from './graph-model';
import { initialPositions, scene, route, type Layout } from './canvas-model';
import { channelNames, help } from './editable';

const icons = {
  altitude: MountainSnow,
  noise: Shuffle,
  mix: Blend,
  invert: Contrast,
  height: Mountain,
  slope: ListFilter,
  range: Scan,
  mask: Shovel,
  palette: Palette,
  output: ArrowDownToLine,
};
type Props = {
  graph: MaterialGraph;
  info: Record<string, string>;
  onChange: (graph: MaterialGraph) => void;
  selected: string;
  select: (id: string) => void;
  error?: string;
  regionId: number;
  remove?: () => void;
};

function MixPreview({
  graph,
  id,
  fallback,
}: {
  graph: MaterialGraph;
  id: string;
  fallback: string;
}) {
  const node = graph.version === 2 ? graph.nodes.find((n) => n.id === id) : undefined;
  const pool = graph.version === 1 ? graph.pool : node?.kind === 'palette' ? node.pool : [];
  const choices = pool.filter((b) => b.weight > 0);
  if (!choices.length) return <span>{fallback}</span>;
  const summary = choices.map((b) => surfaceMaterials[b.id][0] + ' ' + b.weight + ' 份').join('、');
  return (
    <span title={summary} className="mg-mix-preview">
      {choices.slice(0, 3).map((b, i) => (
        <b key={i}>
          <BlockIcon state={b.id} size={22} />
          {choices.length === 1
            ? surfaceMaterials[b.id][0]
            : choices.length === 2
              ? b.weight + ' 份'
              : ''}
        </b>
      ))}
      {choices.length > 2 && '共 ' + choices.length + ' 种'}
    </span>
  );
}

export function GraphCanvas({
  graph,
  info,
  onChange,
  selected,
  select,
  error,
  regionId,
  remove,
}: Props) {
  const layoutKey =
    graph.version === 1
      ? 'owf.material-graph.layout.v1'
      : 'owf.material-graph.layout.v2.' + regionId;
  const initial: Layout = { positions: initialPositions(graph), groups: [] };
  const nativeId = error?.match(/(?:^|」|\s)([A-Za-z][\w-]{0,31}) · /)?.[1];
  return (
    <WorkflowCanvas
      label="材质节点画布"
      layoutKey={layoutKey}
      initial={initial}
      selected={selected}
      select={select}
      remove={remove}
      revision={graph}
      highlight={graph.version === 2}
      names={channelNames}
      model={(positions) => {
        const view = scene(graph, positions);
        const nativeNode = view.cards.find((c) => c.id === nativeId)?.id;
        return {
          ...view,
          issue:
            graphIssue(graph) ??
            (nativeNode && error
              ? { node: nativeNode, text: graphMessage(error, graph) }
              : undefined),
          cards: view.cards.map((c) => ({
            ...c,
            icon: icons[c.kind],
            tip: (c.muted ? '未连到生成结果。' : '') + help[c.kind].join(' 例如，'),
            detail:
              c.kind === 'palette' ? (
                <MixPreview graph={graph} id={c.id} fallback={info[c.id] ?? ''} />
              ) : (
                <span>{info[c.id]}</span>
              ),
          })),
        };
      }}
      connect={(s, source) => {
        const result = route(graph, s, source);
        if ('issue' in result) return result.issue;
        onChange(result.graph);
      }}
    />
  );
}
