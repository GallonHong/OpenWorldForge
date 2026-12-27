import { useState, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { PanelTopOpen, ExternalLink } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import { floatPanel, readPanel, panelStore, type FrameOptions } from './panel-window';
import './windows.css';

export function Detachable(props: FrameOptions & { children: ReactNode; active?: boolean }) {
  if (typeof document === 'undefined') return <>{props.children}</>;
  return <MountedFrame {...props} />;
}
function MountedFrame({
  children,
  active = true,
  ...options
}: FrameOptions & { children: ReactNode; active?: boolean }) {
  const { id, title } = options;
  const [host] = useState(() => {
    const el = document.createElement('div');
    el.className = 'dock-root';
    el.dataset.panelHost = id;
    return el;
  });
  const slot = useRef<HTMLDivElement>(null);
  const [bar, bind] = useState<HTMLElement | null>(null);
  const [error, setError] = useState('');
  const detached = useSyncExternalStore(panelStore.listen, panelStore.read);
  const current = detached.get(id);
  const release = useRef<() => void>(undefined);
  const latest = useRef(options);
  latest.current = options;
  function detach() {
    if (!slot.current || release.current || !active) return;
    setError('');
    try {
      release.current = floatPanel(latest.current, host, slot.current, (message) => {
        release.current = undefined;
        setError(message ?? '');
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : '窗口未能打开，请重试。');
    }
  }
  useLayoutEffect(() => {
    const target = slot.current!;
    if (host.parentElement !== target) target.appendChild(host);
    if (!active) {
      bind(null);
      return;
    }
    function check() {
      const next = host.querySelector<HTMLElement>(
        '.ui-panel-bar,.editor-detail > header,.lib-toolbar,.ui-dialog-bar,[data-dock-bar],:scope > .editor-context,:scope > .ui-foldout,:scope > .edit-panel > .selection-head,:scope > .editor-selection .editor-selection-tools > [aria-label="选取方式"],:scope > .group-actions,:scope > .fb-panel .fb-row,:scope > .selection-bar,:scope > .mg-canvas .mg-tools,:scope > .facade-review > header',
      );
      bind(next);
    }
    const updates = new MutationObserver(check);
    updates.observe(host, { childList: true, subtree: true });
    check();
    const timer = window.setTimeout(() => {
      if (readPanel(id).floating && host.childElementCount) detach();
    }, 30);
    const open = () => detach();
    target.addEventListener('owf-detach', open);
    return () => {
      clearTimeout(timer);
      target.removeEventListener('owf-detach', open);
      updates.disconnect();
      release.current?.();
      release.current = undefined;
      host.remove();
    };
  }, [id, host, active]);
  useLayoutEffect(() => {
    if (!bar || current || id === 'outliner' || id === 'inspector') return;
    const controller = new AbortController(),
      { signal } = controller;
    const node = bar.closest<HTMLElement>('.editor-detail');
    const key = 'owf.panel.v1.inline.' + id;
    const pin = (x: number, y: number, width?: number, height?: number) => {
      if (!node) return;
      const parent = node.offsetParent as HTMLElement | null;
      if (!parent) return;
      const w = parent.clientWidth,
        h = parent.clientHeight;
      if (width && height) {
        node.style.width = Math.min(w, Math.max(300, width)) + 'px';
        node.style.height = Math.min(h, Math.max(160, height)) + 'px';
      }
      node.style.left = Math.max(0, Math.min(w - node.offsetWidth, x)) + 'px';
      node.style.top = Math.max(0, Math.min(h - node.offsetHeight, y)) + 'px';
      node.style.right = 'auto';
    };
    if (node) {
      try {
        const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
        if (Array.isArray(saved) && saved.length === 4 && saved.every(Number.isFinite))
          pin(saved[0], saved[1], saved[2], saved[3]);
      } catch {
        /* Existing styles are the fallback. */
      }
      const save = () => {
        if (!node.isConnected || node.ownerDocument !== document || !node.offsetWidth) return;
        try {
          localStorage.setItem(
            key,
            JSON.stringify([node.offsetLeft, node.offsetTop, node.offsetWidth, node.offsetHeight]),
          );
        } catch {
          /* memory only */
        }
      };
      const size = new ResizeObserver(() => {
        if (node.style.left) pin(node.offsetLeft, node.offsetTop);
        save();
      });
      size.observe(node);
      signal.addEventListener('abort', () => size.disconnect());
      window.addEventListener('resize', () => pin(node.offsetLeft, node.offsetTop), { signal });
      node.addEventListener(
        'owf-reset',
        () => {
          for (const k of ['left', 'top', 'width', 'height', 'right']) node.style.removeProperty(k);
        },
        { signal },
      );
    }
    let start: { id: number; x: number; y: number; left: number; top: number } | undefined;
    bar.addEventListener(
      'pointerdown',
      (e) => {
        if (
          e.button !== 0 ||
          !e.isPrimary ||
          (e.target as Element).closest('button,input,select,textarea,a')
        )
          return;
        start = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          left: node?.offsetLeft ?? 0,
          top: node?.offsetTop ?? 0,
        };
        bar.setPointerCapture(e.pointerId);
        e.preventDefault();
      },
      { signal },
    );
    bar.addEventListener(
      'pointermove',
      (e) => {
        if (!start || e.pointerId !== start.id) return;
        pin(start.left + e.clientX - start.x, start.top + e.clientY - start.y);
      },
      { signal },
    );
    bar.addEventListener(
      'pointerup',
      (e) => {
        if (!start || e.pointerId !== start.id) return;
        start = undefined;
        const owner = bar.ownerDocument.defaultView ?? window;
        if (
          e.clientX < 0 ||
          e.clientX >= owner.innerWidth ||
          e.clientY < 0 ||
          e.clientY >= owner.innerHeight
        )
          detach();
        else if (node)
          try {
            localStorage.setItem(
              key,
              JSON.stringify([
                node.offsetLeft,
                node.offsetTop,
                node.offsetWidth,
                node.offsetHeight,
              ]),
            );
          } catch {
            /* memory only */
          }
      },
      { signal },
    );
    bar.addEventListener(
      'lostpointercapture',
      () => {
        start = undefined;
      },
      { signal },
    );
    window.addEventListener(
      'keydown',
      (e) => {
        if (start && e.code === 'Escape') {
          pin(start.left, start.top);
          start = undefined;
          e.stopImmediatePropagation();
          e.preventDefault();
        }
      },
      { capture: true, signal },
    );
    return () => controller.abort();
  }, [bar, current, id, active]);
  return (
    <div className="dock-slot" data-panel-slot={id} data-floating={!!current} ref={slot}>
      {createPortal(children, host)}
      {bar &&
        createPortal(
          <>
            <ToolButton
              compact
              icon={current ? PanelTopOpen : ExternalLink}
              className="ui-tool dock-toggle"
              label={(current ? '停靠回主窗口 · ' : '移到独立窗口 · ') + title}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (current) current.dock();
                else {
                  // A dock button inside a collapsed details summary should open
                  // its content, never toggle it closed during reparenting.
                  if (bar.tagName === 'SUMMARY') bar.closest('details')!.open = true;
                  detach();
                }
              }}
            />
            {error && (
              <span role="alert" className="dock-error" title={error}>
                {error}
              </span>
            )}
          </>,
          bar,
        )}
    </div>
  );
}
