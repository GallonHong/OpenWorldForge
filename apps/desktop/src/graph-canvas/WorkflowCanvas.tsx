import { Detachable } from '../workspace/Detachable';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from 'react';
import {
  Crosshair,
  Group,
  Ungroup,
  Maximize2,
  Minus,
  Plus,
  RotateCcw,
  type LucideIcon,
} from 'lucide-react';
import { ToolButton, Separator } from '@owf/ui';
import { bounds, fit, height, width, zoomAround, type View } from './graph-model';
import { retainedLayout, type Layout, type CanvasPin } from './canvas-model';
import type { Issue, Channel } from './editable';
import './graph-canvas.css';
type Drag = {
  id: number;
  x: number;
  y: number;
  view: View;
  layout: Layout;
  members: string[];
};

export type WorkflowPin = CanvasPin & { locked?: boolean };
export interface WorkflowModel {
  cards: {
    id: string;
    kind: string;
    title: string;
    muted: boolean;
    tip: string;
    icon: LucideIcon;
    detail: ReactNode;
  }[];
  pins: WorkflowPin[];
  links: { from: string; to: string; d: string; dim: boolean; type?: Channel }[];
  issue?: Issue;
}
interface WorkflowProps {
  label: string;
  layoutKey: string;
  initial: Layout;
  selected: string;
  select: (id: string) => void;
  remove?: () => void;
  revision: unknown;
  highlight: boolean;
  names: Record<Channel, string>;
  model: (pos: Layout['positions']) => WorkflowModel;
  connect: (s: WorkflowPin, source?: string) => Issue | undefined;
}
export function WorkflowCanvas({
  label,
  layoutKey,
  initial,
  selected,
  select,
  remove,
  revision,
  highlight,
  names,
  model,
  connect,
}: WorkflowProps) {
  function loadLayout() {
    try {
      return retainedLayout(initial, localStorage.getItem(layoutKey));
    } catch {
      return initial;
    }
  }
  const viewport = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState(loadLayout);
  const { positions, groups } = layout;
  const { cards, pins, links, issue: problem } = model(positions);

  const [view, setView] = useState<View>({ x: 0, y: 0, zoom: 1 });
  const [multi, setMulti] = useState<string[]>([]);
  const [source, setSource] = useState<string>();
  const [warning, setWarning] = useState<{ node: string; text: string }>();
  const [drag, setDrag] = useState<Drag>();
  const [temporary, setTemporary] = useState(false);
  const start = pins.find((p) => p.node === source && !p.target);
  const issue = warning ?? problem;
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
  }, [revision]);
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
    const view = viewport.current?.ownerDocument.defaultView ?? window;
    view.addEventListener('blur', cancel);
    return () => view.removeEventListener('blur', cancel);
  }, [drag]);
  function begin(e: PointerEvent, node?: string) {
    if (!e.isPrimary || e.button !== 0 || drag) return;
    e.stopPropagation();
    let members: string[] = [];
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
      const p = drag.layout.positions[id]!;
      positions[id] = { x: p.x + dx / drag.view.zoom, y: p.y + dy / drag.view.zoom };
    }
    setLayout({ ...drag.layout, positions });
  }
  function activate(s: WorkflowPin) {
    select(s.node);
    setWarning(undefined);
    if (!s.target) {
      setSource(source === s.node ? undefined : s.node);
      return;
    }
    setWarning(connect(s, source));
    setSource(undefined);
  }
  function zoom(amount: number) {
    const el = viewport.current!;
    setView((v) => zoomAround(v, { x: el.clientWidth / 2, y: el.clientHeight / 2 }, amount));
  }
  function locate(id: string) {
    const el = viewport.current!;
    setView({
      x: el.clientWidth / 2 - positions[id]!.x - width / 2,
      y: el.clientHeight / 2 - positions[id]!.y - height / 2,
      zoom: 1,
    });
    select(id);
  }
  const detachableContent = (
    <div
      className="mg-canvas"
      onKeyDown={(e) => {
        if (e.key === 'Delete' && remove && !e.repeat && !drag) {
          e.preventDefault();
          e.stopPropagation();
          remove();
          return;
        }
        if (e.key === 'Escape' && (source || warning || drag)) {
          e.stopPropagation();
          e.preventDefault();
          cancel();
        }
      }}
    >
      <div className="mg-row mg-tools">
        <div className="mg-key" aria-label="连线类型">
          {(['height', 'mask', 'material'] as const).map((key) => (
            <span key={key} data-type={key} className="mg-channel">
              {names[key]}
            </span>
          ))}
        </div>
        <ToolButton label="缩小画布" compact icon={Minus} onClick={() => zoom(0.8)} />
        <span>{Math.round(view.zoom * 100)}%</span>
        <ToolButton label="放大画布" compact icon={Plus} onClick={() => zoom(1.25)} />
        <ToolButton label="适应画布" compact icon={Maximize2} onClick={() => frame()} />
        {highlight && (
          <ToolButton
            label="定位所选节点"
            compact
            icon={Crosshair}
            onClick={() => locate(selected)}
          />
        )}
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
        aria-label={label}
        title="拖动空白平移，滚轮缩放，按住 Shift 多选节点"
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
            {links.map((edge, i) => (
              <path
                key={i}
                d={edge.d}
                data-type={edge.type}
                data-active={edge.from === selected || edge.to === selected}
                data-dim={edge.dim}
              />
            ))}
          </svg>
          {cards.map(({ id, kind, title, muted, tip, icon: Icon, detail }) => {
            const p = positions[id]!;
            return (
              <div
                key={id}
                className="mg-node"
                data-node={id}
                data-kind={kind}
                data-muted={muted}
                data-error={issue?.node === id}
                data-active={multi.length ? multi.includes(id) : id === selected}
                style={{ left: p.x, top: p.y, width, height }}
              >
                <button
                  type="button"
                  className="mg-card"
                  aria-label={title}
                  title={tip}
                  aria-pressed={selected === id}
                  onPointerDown={(e) => begin(e, id)}
                  onClick={(e) => {
                    if (!e.detail) select(id);
                  }}
                >
                  <strong>
                    <Icon />
                    {title}
                  </strong>
                  {detail}
                </button>
                {pins.map((s, i) => {
                  if (s.node !== id) return null;
                  const { label, paired, at: a } = s;
                  const enabled =
                    start && s.target && highlight && !s.locked
                      ? start.type === s.type && start.node !== id
                      : undefined;
                  return (
                    <button
                      key={i}
                      className="mg-port"
                      disabled={s.locked}
                      data-input={!!s.target}
                      data-port={s.target ?? 'out'}
                      data-type={s.type}
                      data-available={enabled}
                      data-connected={!!paired}
                      type="button"
                      aria-label={label}
                      title={
                        s.locked
                          ? label + ' · 必经步骤，保持连接'
                          : label +
                            (s.target && paired ? (source ? ' · 替换输入' : ' · 单击断开') : '')
                      }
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
        {start ? (
          <span>
            {cards.find((c) => c.id === source)?.title} · {names[start.type]}
            输出已选，点输入连接 · Esc 取消
          </span>
        ) : issue ? (
          <>
            <span className="wp-warning">{issue.text}</span>
            <ToolButton label="定位错误" icon={Crosshair} onClick={() => locate(issue.node)} />
          </>
        ) : temporary ? (
          '布局仅本次有效'
        ) : (
          '点圆形输出，再点方形输入。单击已接的方形可断开。'
        )}
      </div>
    </div>
  );
  return (
    <Detachable id={'graph-' + layoutKey} title={label} width={960} height={680}>
      {detachableContent}
    </Detachable>
  );
}
