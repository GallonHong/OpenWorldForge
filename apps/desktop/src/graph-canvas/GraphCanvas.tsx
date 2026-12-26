import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import {
  Crosshair,
  Group,
  Ungroup,
  Maximize2,
  Minus,
  Plus,
  RotateCcw,
  ArrowDownToLine,
  Mountain,
  Shovel,
  Scan,
  ListFilter,
  Palette,
} from 'lucide-react';
import { ToolButton, Separator } from '@owf/ui';
import { surfaceNodes, type SurfaceNode, type MaterialGraph } from '@owf/client';
import {
  anchor,
  bounds,
  connect,
  connected,
  fit,
  height,
  inputFor,
  issueFor,
  nodes,
  sockets,
  startPositions,
  width,
  wire,
  zoomAround,
  type Positions,
  type Socket,
  type View,
} from './graph-model';

const icons = {
  height: Mountain,
  slope: ListFilter,
  range: Scan,
  mask: Shovel,
  palette: Palette,
  output: ArrowDownToLine,
};
type Layout = { positions: Positions; groups: SurfaceNode[][] };
const layoutKey = 'owf.material-graph.layout.v1';
const initial: Layout = { positions: startPositions, groups: [] };
function loadLayout(): Layout {
  try {
    const data: Layout = JSON.parse(localStorage.getItem(layoutKey) ?? 'null');
    if (
      data &&
      nodes.every((id) =>
        [data.positions[id]?.x, data.positions[id]?.y].every(
          (n) => Number.isFinite(n) && Math.abs(n) < 10000,
        ),
      ) &&
      Array.isArray(data.groups) &&
      data.groups.length <= 3 &&
      data.groups.every(
        (g) =>
          Array.isArray(g) && g.length >= 2 && g.length <= 6 && g.every((id) => nodes.includes(id)),
      )
    )
      return data;
  } catch {
    /* Unavailable preferences leave the document intact. */
  }
  return initial;
}
type Drag = {
  id: number;
  x: number;
  y: number;
  view: View;
  layout: Layout;
  members: SurfaceNode[];
};
type Props = {
  graph: MaterialGraph;
  info: Record<SurfaceNode, string>;
  onChange: (graph: MaterialGraph) => void;
  selected: SurfaceNode;
  select: (id: SurfaceNode) => void;
  error?: string;
};

export function GraphCanvas({ graph, info, onChange, selected, select, error }: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState(loadLayout);
  const { positions, groups } = layout;
  const [view, setView] = useState<View>({ x: 0, y: 0, zoom: 1 });
  const [multi, setMulti] = useState<SurfaceNode[]>([]);
  const [source, setSource] = useState<SurfaceNode>();
  const [warning, setWarning] = useState<{ node: SurfaceNode; text: string }>();
  const [drag, setDrag] = useState<Drag>();
  const [temporary, setTemporary] = useState(false);
  const issue =
    warning ??
    issueFor(graph.edges) ??
    (error && nodes.some((id) => error.includes(id))
      ? { node: nodes.find((id) => error.includes(id))!, text: error }
      : undefined);
  const grouped = groups.find((g) => g.includes(selected));
  function persist(next: Layout) {
    setLayout(next);
    try {
      localStorage.setItem(layoutKey, JSON.stringify(next));
      setTemporary(false);
    } catch {
      setTemporary(true);
    }
  }
  function frame(pos = positions) {
    const el = viewport.current!;
    if (el.clientHeight > 80 && el.clientWidth > 80)
      setView(fit(pos, el.clientWidth, el.clientHeight));
  }
  const currentPos = useRef(positions);
  useLayoutEffect(() => {
    currentPos.current = positions;
  }, [positions]);
  useLayoutEffect(() => {
    const el = viewport.current!;
    const observe = new ResizeObserver(() => frame(currentPos.current));
    observe.observe(el);
    function wheel(e: WheelEvent) {
      e.preventDefault();
      const box = el.getBoundingClientRect();
      setView((v) =>
        zoomAround(
          v,
          { x: e.clientX - box.left, y: e.clientY - box.top },
          e.deltaY > 0 ? 0.88 : 1 / 0.88,
        ),
      );
    }
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      observe.disconnect();
      el.removeEventListener('wheel', wheel);
    };
  }, []);
  useEffect(() => {
    setSource(undefined);
    setWarning(undefined);
  }, [graph]);
  function cancel() {
    if (drag) {
      setLayout(drag.layout);
      setView(drag.view);
      setDrag(undefined);
    }
    setWarning(undefined);
    setSource(undefined);
  }
  useEffect(() => {
    if (!drag) return;
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, [drag]);
  function begin(e: PointerEvent, node?: SurfaceNode) {
    if (!e.isPrimary || e.button !== 0 || drag) return;
    e.stopPropagation();
    let members: SurfaceNode[] = [];
    if (node) {
      if (e.shiftKey) {
        const set = new Set(multi.length ? multi : [selected]);
        if (set.has(node)) set.delete(node);
        else set.add(node);
        setMulti([...set]);
        return;
      }
      members = groups.find((g) => g.includes(node)) ?? [node];
      select(node);
    } else {
      setSource(undefined);
      setWarning(undefined);
    }
    setMulti([]);
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ id: e.pointerId, x: e.clientX, y: e.clientY, layout, view, members });
  }
  function move(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    if (!drag.members.length) {
      setView({ ...drag.view, x: drag.view.x + dx, y: drag.view.y + dy });
      return;
    }
    const positions = { ...drag.layout.positions };
    for (const id of drag.members) {
      const p = drag.layout.positions[id];
      positions[id] = { x: p.x + dx / drag.view.zoom, y: p.y + dy / drag.view.zoom };
    }
    setLayout({ ...drag.layout, positions });
  }
  function activate(s: Socket) {
    select(s.node);
    setWarning(undefined);
    if (!s.target) {
      setSource(source === s.node ? undefined : s.node);
      return;
    }
    if (source && inputFor(source, s.node) !== s) {
      setWarning({
        node: s.node,
        text: `${surfaceNodes[source]} 不能接入此端口，请选择 ${surfaceNodes[s.target]} 输出`,
      });
      setSource(undefined);
      return;
    }
    if (!source && !connected(graph.edges, s)) {
      setWarning({ node: s.node, text: '请先选择输出端口，再点击此处连接' });
      return;
    }
    onChange({ ...graph, edges: connect(graph.edges, s, source) });
    setSource(undefined);
  }
  function zoom(amount: number) {
    const el = viewport.current!;
    setView((v) => zoomAround(v, { x: el.clientWidth / 2, y: el.clientHeight / 2 }, amount));
  }
  function locate(id: SurfaceNode) {
    const el = viewport.current!;
    setView({
      x: el.clientWidth / 2 - positions[id].x - width / 2,
      y: el.clientHeight / 2 - positions[id].y - height / 2,
      zoom: 1,
    });
    select(id);
  }
  return (
    <div
      className="mg-canvas"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && (source || warning || drag)) {
          e.stopPropagation();
          e.preventDefault();
          cancel();
        }
      }}
    >
      <div className="mg-row mg-tools">
        <ToolButton label="缩小画布" compact icon={Minus} onClick={() => zoom(0.8)} />
        <span>{Math.round(view.zoom * 100)}%</span>
        <ToolButton label="放大画布" compact icon={Plus} onClick={() => zoom(1.25)} />
        <ToolButton label="适应画布" compact icon={Maximize2} onClick={() => frame()} />
        <Separator />
        <ToolButton
          label="分组"
          title="按住 Shift 点选多个节点后分组"
          icon={Group}
          disabled={multi.length < 2}
          onClick={() => {
            persist({
              positions,
              groups: [...groups.filter((g) => !multi.some((id) => g.includes(id))), multi],
            });
            select(multi[0]!);
            setMulti([]);
            frame();
          }}
        />
        <ToolButton
          label="解组"
          icon={Ungroup}
          disabled={!grouped}
          onClick={() => persist({ positions, groups: groups.filter((g) => g !== grouped) })}
        />
        <ToolButton
          label="复位布局"
          icon={RotateCcw}
          onClick={() => {
            persist(initial);
            frame(initial.positions);
            setMulti([]);
          }}
        />
      </div>
      <div
        className="mg-viewport"
        ref={viewport}
        role="group"
        aria-label="材质节点画布"
        tabIndex={0}
        style={{
          backgroundSize: view.zoom * 20 + 'px ' + view.zoom * 20 + 'px',
          backgroundPosition: view.x + 'px ' + view.y + 'px',
        }}
        onPointerDown={(e) => begin(e)}
        onPointerMove={move}
        onPointerCancel={cancel}
        onPointerUp={(e) => {
          if (drag?.id === e.pointerId) {
            if (drag.members.length) persist(layout);
            setDrag(undefined);
          }
        }}
        onLostPointerCapture={(e) => {
          if (drag?.id === e.pointerId) setDrag(undefined);
        }}
      >
        <div
          className="mg-transform"
          style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.zoom})` }}
        >
          {groups.map((group, i) => {
            const b = bounds(positions, group);
            return (
              <div
                key={i}
                className="mg-group"
                style={{ left: b.x - 16, top: b.y - 24, width: b.w + 32, height: b.h + 40 }}
              >
                组 {i + 1}
              </div>
            );
          })}
          <svg className="mg-wires" aria-hidden="true">
            {graph.edges.map((edge, i) => (
              <path
                key={i}
                d={wire(edge, positions)}
                data-active={edge.includes(selected)}
                data-dim={graph.bypass && edge.includes('slope')}
              />
            ))}
          </svg>
          {nodes.map((id) => {
            const Icon = icons[id],
              p = positions[id];
            return (
              <div
                key={id}
                className="mg-node"
                data-node={id}
                data-error={issue?.node === id}
                data-active={multi.length ? multi.includes(id) : id === selected}
                style={{ left: p.x, top: p.y, width, height }}
              >
                <button
                  type="button"
                  className="mg-card"
                  aria-label={surfaceNodes[id]}
                  aria-pressed={selected === id}
                  onPointerDown={(e) => begin(e, id)}
                  onClick={(e) => {
                    if (!e.detail) select(id);
                  }}
                >
                  <strong>
                    <Icon />
                    {surfaceNodes[id]}
                  </strong>
                  <span>{info[id]}</span>
                </button>
                {sockets.map((s, i) => {
                  if (s.node !== id) return null;
                  const a = anchor(s.side);
                  const label =
                    surfaceNodes[id] + (s.target ? ' 输入 · ' + surfaceNodes[s.target] : ' 输出');
                  const paired = connected(graph.edges, s);
                  return (
                    <button
                      key={i}
                      className="mg-port"
                      data-input={!!s.target}
                      data-connected={!!paired}
                      type="button"
                      aria-label={label}
                      title={label + (s.target && paired ? ' · 单击断开' : '')}
                      aria-pressed={!s.target ? source === id : undefined}
                      style={{ left: a.x, top: a.y }}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => activate(s)}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      <div className="mg-tip mg-row" role="status">
        {issue ? (
          <>
            <span className="wp-warning">{issue.text}</span>
            <ToolButton label="定位错误" icon={Crosshair} onClick={() => locate(issue.node)} />
          </>
        ) : source ? (
          surfaceNodes[source] + ' 输出已选，点击输入连接 · Esc 取消'
        ) : temporary ? (
          '布局仅本次有效'
        ) : (
          '拖动空白平移 · Shift 多选 · 点输出再点输入连线，单击已接输入可断开'
        )}
      </div>
    </div>
  );
}
