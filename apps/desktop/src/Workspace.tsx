import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent,
  type ReactNode,
} from 'react';
import {
  clamp,
  defaultLayout,
  fitLayout,
  other,
  place,
  readLayout,
  storageKey,
  type Layout,
  type PanelId,
  type Side,
} from './layout';
import { installDialogHost, type MenuAction } from '@owf/ui';
import './workspace.css';
import { Detachable } from './workspace/Detachable';
import { panelStore, clearPositions } from './workspace/panel-window';
export { Detachable };
const workbenches = new Set([
  '世界规划',
  '三维规划预览',
  '街区生成图',
  '选址与智能放置',
  '方块库',
  '资源包管理',
  '智能识别工作台',
  '单栋提取',
  '人工基准',
  '多选与带孔编辑',
  '视口与按键',
  '新建工程',
  '最近工程与草稿',
  '导出新结构',
  '保存世界工程',
  '操作记录',
  '运行信息',
  '操作指南',
]);
function WorkbenchFrame({ title, children }: { title: string; children: ReactNode }) {
  if (!workbenches.has(title) && !title.includes('工作台')) return <>{children}</>;
  return (
    <Detachable id={'studio-' + title} title={title} width={1180} height={760}>
      {children}
    </Detachable>
  );
}
installDialogHost(WorkbenchFrame);

export function useWorkspace() {
  const floating = useSyncExternalStore(panelStore.listen, panelStore.read, panelStore.read);
  const [layout, setLayout] = useState(readLayout);
  const [unsaved, setUnsaved] = useState(false);
  const [visible, setVisible] = useState(() => window.innerWidth > 740);
  const body = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = body.current!;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const compact = window.matchMedia('(max-width: 740px)');
    const change = () => setVisible(!compact.matches);
    compact.addEventListener('change', change);
    return () => {
      observer.disconnect();
      compact.removeEventListener('change', change);
    };
  }, []);
  function save(next: Layout) {
    setLayout(next);
    setVisible(true);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setUnsaved(false);
    } catch {
      setUnsaved(true);
    }
  }
  const toggle = () => setVisible((v) => !v);
  const fit = fitLayout(layout, size.width, size.height);
  const items: MenuAction[] = [
    { label: '大纲与细节', checked: visible, shortcut: 'Shift + Space', run: toggle },
    {
      label: '停靠左侧',
      checked: fit.dock === 'left',
      run: () => save({ ...layout, dock: 'left' }),
    },
    {
      label: '停靠右侧',
      checked: fit.dock === 'right',
      run: () => save({ ...layout, dock: 'right' }),
    },
    {
      label: '两侧分栏',
      checked: fit.dock === 'split',
      disabled: !fit.canSplit,
      shortcut: fit.canSplit ? undefined : '需宽度 ≥ 990px',
      run: () => save({ ...layout, dock: 'split' }),
    },
    { label: '交换面板位置', run: () => save({ ...layout, first: other(layout.first) }) },
    {
      label: '重置工作区布局',
      run: () => {
        panelStore.recover();
        clearPositions();
        save(defaultLayout);
      },
    },
    {
      label: '收回全部独立窗口',
      disabled: !floating.size,
      run: () => {
        panelStore.recover();
        setVisible(true);
      },
    },
    ...[...floating.values()].flatMap((f) => [
      { label: '前往 · ' + f.title, run: f.focus },
      {
        label: '收回 · ' + f.title,
        run: () => {
          f.dock();
          setVisible(true);
        },
      },
    ]),
  ];
  return { body, size, layout, visible, save, toggle, items, unsaved, floating };
}

type Divider = Side | 'rows';
type Gesture = { pointer: number; x: number; y: number } & (
  { kind: 'dock'; panel: PanelId } | { kind: 'resize'; divider: Divider; start: number }
);
type Drop = { side: Side; above: boolean; layout: Layout };

export function Workspace({
  workspace,
  children,
  outliner,
  inspector,
}: {
  workspace: ReturnType<typeof useWorkspace>;
  children: ReactNode;
  outliner?: ReactNode;
  inspector?: ReactNode;
}) {
  const { body, size, layout, visible, save, floating } = workspace;
  const [draft, preview] = useState<Layout>();
  const [drop, highlight] = useState<Drop | null>();
  const gesture = useRef<Gesture | null>(null);
  const fit = fitLayout(draft ?? layout, size.width, size.height);
  const { left, right, dock, gap, compact, top, space, minHeight } = fit;
  const home = (id: PanelId) => !floating.has(id);
  const shown = visible && !!outliner && (home('outliner') || home('inspector'));
  const split = dock === 'split';
  const single = home('outliner') !== home('inspector');
  const hasLeft = left && (!split || home(layout.first)) ? left : 0;
  const hasRight = right && (!split || home(other(layout.first))) ? right : 0;
  const columns =
    shown && !compact
      ? [hasLeft, hasLeft && gap, 'minmax(0,1fr)', hasRight && gap, hasRight]
      : [0, 0, 'minmax(0,1fr)', 0, 0];

  function cancel() {
    gesture.current = null;
    preview(undefined);
    highlight(undefined);
  }
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (!gesture.current) return;
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        cancel();
      }
    }
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', cancel);
    };
  }, []);
  useLayoutEffect(cancel, [size, shown]);

  function start(e: PointerEvent, action: Gesture) {
    if (e.button !== 0 || gesture.current || !e.isPrimary) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = action;
  }
  function adjusted(id: Divider, value: number): Layout {
    if (id === 'rows')
      return { ...layout, ratio: clamp(value, minHeight, space - minHeight) / space };
    return {
      ...layout,
      // Pin the opposite visible width if a smaller window constrained both sides.
      ...(split && { left, right }),
      [id]: Math.round(clamp(value, fit.minWidth, id === 'left' ? fit.maxLeft : fit.maxRight)),
    };
  }
  function move(e: PointerEvent, end = false) {
    const g = gesture.current;
    if (!g || e.pointerId !== g.pointer) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (g.kind === 'resize') {
      const delta = g.divider === 'rows' ? dy : g.divider === 'left' ? dx : -dx;
      if (delta !== 0) {
        const next = adjusted(g.divider, g.start + delta);
        if (end) save(next);
        else preview(next);
      } else preview(undefined);
    } else if (Math.hypot(dx, dy) >= 5) {
      const rect = body.current!.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const side = x < rect.width / 2 ? 'left' : 'right';
      const edge = Math.max(fit[side], rect.width * 0.22);
      const inside = x >= 0 && x <= rect.width && y >= 0 && y <= rect.height;
      if (inside && (side === 'left' ? x : rect.width - x) <= edge) {
        const above = y < rect.height / 2;
        const next = place(layout, fit, g.panel, side, above);
        if (end) save(next);
        else highlight({ side, above, layout: next });
      } else if (
        end &&
        (e.clientX < 0 || e.clientX >= innerWidth || e.clientY < 0 || e.clientY >= innerHeight)
      ) {
        body.current
          ?.querySelector('[data-panel-slot="' + g.panel + '"]')
          ?.dispatchEvent(new Event('owf-detach'));
      } else highlight(null);
    } else highlight(undefined);
    if (end) cancel();
  }

  function divider(id: Divider, value: number, min: number, max: number, label: string) {
    const rows = id === 'rows';
    return (
      <div
        role="separator"
        className={'divider ' + id + (rows ? ' ' + dock : '')}
        aria-label={label}
        tabIndex={0}
        aria-orientation={rows ? 'horizontal' : 'vertical'}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        title={label + ' · 拖动或使用方向键，双击复位'}
        onDoubleClick={() => save(rows ? { ...layout, ratio: 0.5 } : { ...layout, [id]: 0 })}
        onPointerDown={(e) => {
          e.currentTarget.focus();
          start(e, {
            pointer: e.pointerId,
            x: e.clientX,
            y: e.clientY,
            kind: 'resize',
            divider: id,
            start: value,
          });
        }}
        onKeyDown={(e) => {
          const step = id === 'right' ? -12 : 12;
          const next =
            e.key === 'Home'
              ? min
              : e.key === 'End'
                ? max
                : e.key === (rows ? 'ArrowUp' : 'ArrowLeft')
                  ? value - step
                  : e.key === (rows ? 'ArrowDown' : 'ArrowRight')
                    ? value + step
                    : null;
          if (next === null) return;
          e.preventDefault();
          e.stopPropagation();
          save(adjusted(id, next));
        }}
      />
    );
  }

  function panel(id: PanelId, node: ReactNode) {
    if (!node) return null;
    const first = id === layout.first;
    const side = split ? (first ? 'left' : 'right') : dock;
    return (
      <Detachable id={id} title={id === 'outliner' ? '大纲' : '细节'} width={440} height={700}>
        <div
          className={'dock-panel ' + side + ' ' + id}
          hidden={!shown && home(id)}
          style={{ gridRow: split || single ? '1 / -1' : first ? '1' : '3' }}
          onPointerDown={(e) => {
            if (!home(id) || !(e.target as Element).closest('.ui-panel-bar h2')) return;
            start(e, { pointer: e.pointerId, x: e.clientX, y: e.clientY, kind: 'dock', panel: id });
          }}
        >
          {node}
        </div>
      </Detachable>
    );
  }
  const previewSize = drop && fitLayout(drop.layout, size.width, size.height);
  const full = drop?.layout.dock === 'split';
  return (
    <div
      ref={body}
      className="workspace-body"
      style={{
        gridTemplateColumns: columns.map((c) => (typeof c === 'number' ? c + 'px' : c)).join(' '),
        gridTemplateRows: top + 'px ' + gap + 'px minmax(0,1fr)',
      }}
      onPointerMove={(e) => move(e)}
      onPointerUp={(e) => move(e, true)}
      onLostPointerCapture={(e) => {
        if (gesture.current?.pointer === e.pointerId) cancel();
      }}
    >
      {children}
      {panel('outliner', outliner)}
      {panel('inspector', inspector)}
      {shown &&
        !compact &&
        hasLeft > 0 &&
        divider('left', left, fit.minWidth, fit.maxLeft, '左栏宽度')}
      {shown &&
        !compact &&
        hasRight > 0 &&
        divider('right', right, fit.minWidth, fit.maxRight, '右栏宽度')}
      {shown &&
        !split &&
        !single &&
        divider('rows', top, minHeight, space - minHeight, '上方面板高度')}
      {drop !== undefined && (
        <div className="dock-guide" aria-hidden="true">
          {drop && previewSize && (
            <div
              className="drop-preview"
              style={{
                [drop.side]: 0,
                width: previewSize[drop.side],
                top: full || drop.above ? 0 : previewSize.top + gap,
                bottom: full || !drop.above ? 0 : space - previewSize.top + gap,
              }}
            />
          )}
          <span>
            {drop
              ? (drop.side === 'left' ? '停靠左侧' : '停靠右侧') +
                (full ? '' : drop.above ? ' · 上方' : ' · 下方')
              : '拖到左侧或右侧停靠，拖出窗口可独立显示'}
            　Esc 取消
          </span>
        </div>
      )}
    </div>
  );
}
