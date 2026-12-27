import { GripVertical } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import './editor.css';

export function ContextBar({ children }: { children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<[number, number] | null>(null);
  const [at, move] = useState<[number, number]>();
  function place(x: number, y: number) {
    const el = panel.current,
      parent = el?.parentElement;
    if (!el || !parent) return;
    move([
      Math.max(0, Math.min(parent.clientWidth - el.offsetWidth, x)),
      Math.max(0, Math.min(parent.clientHeight - el.offsetHeight, y)),
    ]);
  }
  useEffect(() => {
    const el = panel.current!;
    const observer = new ResizeObserver(() => {
      if (at) place(...at);
    });
    observer.observe(el);
    observer.observe(el.parentElement!);
    return () => observer.disconnect();
  }, [at?.[0], at?.[1]]);
  return (
    <div
      ref={panel}
      className="editor-context"
      role="group"
      aria-label="当前操作"
      style={at ? { left: at[0], top: at[1], bottom: 'auto', transform: 'none' } : undefined}
    >
      <button
        type="button"
        className="editor-grip"
        title="拖动任务栏，双击复位"
        aria-label="移动任务栏"
        onDoubleClick={() => move(undefined)}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const el = panel.current!,
            r = el.getBoundingClientRect(),
            p = el.parentElement!.getBoundingClientRect();
          drag.current = [e.clientX - r.left + p.left, e.clientY - r.top + p.top];
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (drag.current) place(e.clientX - drag.current[0], e.clientY - drag.current[1]);
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onKeyDown={(e) => {
          const el = panel.current!;
          if (e.code === 'Home') {
            move(undefined);
            e.preventDefault();
          }
          if (!e.code.startsWith('Arrow')) return;
          e.preventDefault();
          const rect = el.getBoundingClientRect(),
            p = el.parentElement!.getBoundingClientRect();
          place(
            rect.left -
              p.left +
              Number(e.code === 'ArrowRight') * 10 -
              Number(e.code === 'ArrowLeft') * 10,
            rect.top -
              p.top +
              Number(e.code === 'ArrowDown') * 10 -
              Number(e.code === 'ArrowUp') * 10,
          );
        }}
      >
        <GripVertical size={15} />
      </button>
      {children}
    </div>
  );
}
