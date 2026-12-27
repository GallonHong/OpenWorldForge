import { GripVertical, RotateCcw } from 'lucide-react';
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { XYZ } from '@owf/client';
import './editor.css';
import './context-bar.css';

// A docked or detached inspector owns the live tool draft. Render its controls
// in the remaining main viewport without mirroring or reinitialising that draft.
export const ToolBarHost = createContext<{
  host: HTMLElement | null;
  reveal: () => void;
  locate?: (at: XYZ, label: string) => void;
}>({
  host: null,
  reveal: () => {},
});
export function ToolActions({ children }: { children: ReactNode }) {
  const { host } = useContext(ToolBarHost);
  return host ? createPortal(<ContextBar>{children}</ContextBar>, host) : null;
}

type Position = [number, number];
export function useBarPosition<T extends HTMLElement = HTMLDivElement>() {
  const panel = useRef<T>(null);
  const drag = useRef<{ id: number; dx: number; dy: number; before?: Position }>(undefined);
  const [at, move] = useState<Position>();
  const [expanded, show] = useState(false);
  const [compact, shrink] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  function clamp(el: HTMLElement, x: number, y: number): Position {
    const parent = el.offsetParent as HTMLElement | null;
    if (!parent) return [x, y];
    return [
      Math.max(0, Math.min(parent.clientWidth - el.offsetWidth, x)),
      Math.max(0, Math.min(parent.clientHeight - el.offsetHeight, y)),
    ];
  }
  function place(x: number, y: number) {
    if (panel.current) move(clamp(panel.current, x, y));
  }
  useLayoutEffect(() => {
    const el = panel.current!;
    let parent: Element | null = null;
    function measure() {
      const nextParent = el.offsetParent;
      if (!nextParent || el.ownerDocument.body.classList.contains('owf-detached')) return;
      if (parent !== nextParent) {
        if (parent) observer.unobserve(parent);
        parent = nextParent;
        observer.observe(parent);
      }
      shrink(parent.clientWidth < 620 || parent.clientHeight < 290);
      move((last) => {
        if (!last) return last;
        const next = clamp(el, ...last);
        return next[0] === last[0] && next[1] === last[1] ? last : next;
      });
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = panel.current!,
      view = el.ownerDocument.defaultView!;
    function cancel() {
      const from = drag.current;
      if (!from) return;
      drag.current = undefined;
      move(from.before);
      const grip = el.querySelector<HTMLElement>('.editor-grip');
      if (grip?.hasPointerCapture(from.id)) grip.releasePointerCapture(from.id);
    }
    function escape(e: KeyboardEvent) {
      if (
        e.key !== 'Escape' ||
        e.isComposing ||
        e.defaultPrevented ||
        el.ownerDocument.querySelector('dialog:modal,[role=menu]')
      )
        return;
      const refine = el.querySelector<HTMLDetailsElement>('details[open]');
      if (drag.current) cancel();
      else if (refine) {
        refine.open = false;
        refine.querySelector('summary')?.focus();
      } else if (compact && expanded) {
        show(false);
        more.current?.focus();
      } else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    view.addEventListener('blur', cancel);
    view.addEventListener('keydown', escape, true);
    return () => {
      view.removeEventListener('blur', cancel);
      view.removeEventListener('keydown', escape, true);
    };
  }, [compact, expanded]);
  const grip = (
    <>
      <button
        type="button"
        className="editor-grip"
        title="拖动任务栏，双击或按 Home 恢复底部居中"
        aria-label="移动任务栏"
        onDoubleClick={() => move(undefined)}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return;
          const el = panel.current!,
            r = el.getBoundingClientRect(),
            p = el.offsetParent!.getBoundingClientRect();
          drag.current = {
            id: e.pointerId,
            dx: e.clientX - r.left + p.left,
            dy: e.clientY - r.top + p.top,
            before: at,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d?.id === e.pointerId) place(e.clientX - d.dx, e.clientY - d.dy);
        }}
        onPointerUp={() => {
          drag.current = undefined;
        }}
        onLostPointerCapture={() => {
          if (drag.current) move(drag.current.before);
          drag.current = undefined;
        }}
        onKeyDown={(e) => {
          const el = panel.current!;
          if (e.code === 'Home') {
            move(undefined);
            e.preventDefault();
            return;
          }
          if (!e.code.startsWith('Arrow')) return;
          e.preventDefault();
          const r = el.getBoundingClientRect(),
            p = el.offsetParent!.getBoundingClientRect();
          place(
            r.left -
              p.left +
              Number(e.code === 'ArrowRight') * 10 -
              Number(e.code === 'ArrowLeft') * 10,
            r.top - p.top + Number(e.code === 'ArrowDown') * 10 - Number(e.code === 'ArrowUp') * 10,
          );
        }}
      >
        <GripVertical size={15} />
      </button>
      {!!at && (
        <button
          className="editor-home"
          type="button"
          aria-label="恢复底部居中"
          title="恢复底部居中"
          onClick={() => move(undefined)}
        >
          <RotateCcw size={14} />
        </button>
      )}
    </>
  );
  const style = at
    ? { left: at[0], top: at[1], bottom: 'auto', right: 'auto', transform: 'none' }
    : undefined;
  return { panel, style, grip, compact, expanded, show, more };
}
export function ContextBar({ children }: { children: ReactNode }) {
  const { panel, style, grip, compact, expanded, show, more } = useBarPosition();
  return (
    <div
      ref={panel}
      className="editor-context"
      role="group"
      aria-label="当前操作"
      data-compact={compact}
      data-expanded={expanded}
      style={style}
    >
      {grip}
      <div className="editor-context-items">{children}</div>
      {compact && (
        <button ref={more} type="button" aria-expanded={expanded} onClick={() => show(!expanded)}>
          {expanded ? '收起' : '更多'}
        </button>
      )}
    </div>
  );
}
