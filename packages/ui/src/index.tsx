import {
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
  type ComponentType,
  type KeyboardEvent,
} from 'react';
import { ChevronDown, ChevronRight, Search, X, Check, type LucideIcon } from 'lucide-react';

type WithLabel = { label: string; icon: LucideIcon };
export function ToolButton({
  label,
  icon: Icon,
  active,
  compact = false,
  shortcut,
  ...button
}: WithLabel & { active?: boolean; compact?: boolean; shortcut?: string } & Omit<
    ComponentProps<'button'>,
    'children'
  >) {
  return (
    <button
      type="button"
      className="ui-tool"
      aria-label={label}
      aria-pressed={active}
      title={shortcut ? label + ' (' + shortcut + ')' : label}
      {...button}
    >
      <Icon aria-hidden="true" />
      {!compact && <span>{label}</span>}
    </button>
  );
}

export function Separator() {
  return <span className="ui-sep" aria-hidden="true" />;
}

export function Select<T extends string>({
  label,
  icon: Icon,
  options,
  value,
  onChange,
}: WithLabel & {
  options: Record<T, string>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <label className="ui-select" title={label}>
      <Icon aria-hidden="true" />
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {Object.entries<string>(options).map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
      <ChevronDown aria-hidden="true" />
    </label>
  );
}

export function SearchField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="ui-search">
      <Search aria-hidden="true" />
      <input
        ref={input}
        type="search"
        placeholder={label}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
            e.stopPropagation();
            onChange('');
          }
        }}
      />
      {value && (
        <ToolButton
          compact
          label="清除搜索"
          icon={X}
          onClick={() => {
            onChange('');
            input.current?.focus();
          }}
        />
      )}
    </div>
  );
}

export function Panel({
  label,
  icon: Icon,
  actions,
  children,
}: WithLabel & { actions?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="ui-panel" aria-labelledby={id}>
      <div className="ui-panel-bar">
        <h2 id={id}>
          <Icon aria-hidden="true" />
          {label}
        </h2>
        {actions}
      </div>
      <div className="ui-panel-body">{children}</div>
    </section>
  );
}

export function Foldout({
  label,
  children,
  initial = true,
}: {
  label: string;
  children: ReactNode;
  initial?: boolean;
}) {
  const [open, setOpen] = useState(initial);
  return (
    <div className="ui-foldout">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown /> : <ChevronRight />}
        {label}
      </button>
      <div hidden={!open}>{children}</div>
    </div>
  );
}

export function Property({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ui-property">
      <span>{label}</span>
      <div>{children}</div>
    </div>
  );
}

export function VectorReadout({ values }: { values: readonly number[] }) {
  return (
    <div className="ui-vector">
      {['X', 'Y', 'Z'].map((axis, i) => (
        <span key={axis}>
          <b>{axis}</b>
          {Number(values[i]?.toFixed(2))}
        </span>
      ))}
    </div>
  );
}

export type MenuAction = {
  label: string;
  run: () => void;
  shortcut?: string;
  checked?: boolean;
  disabled?: boolean;
};
export function CommandMenu({ label, items }: { label: string; items: MenuAction[] }) {
  const [open, setOpen] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const last = useRef(false);
  useLayoutEffect(() => {
    if (!open) return;
    const triggerEl = trigger.current!;
    const doc = triggerEl.ownerDocument;
    const view = doc.defaultView!;
    const menu = holder.current!.querySelector<HTMLDivElement>('[role=menu]')!;
    const place = () => {
      const anchor = triggerEl.getBoundingClientRect();
      const roomBelow = view.innerHeight - anchor.bottom - 8;
      const roomAbove = anchor.top - 8;
      const above = roomBelow < Math.min(menu.scrollHeight, 230) && roomAbove > roomBelow;
      menu.style.maxHeight = Math.max(40, above ? roomAbove : roomBelow) + 'px';
      const x = Math.min(view.innerWidth - menu.offsetWidth - 4, anchor.left);
      menu.style.left = Math.max(4, x) + 'px';
      menu.style.top =
        Math.max(4, above ? anchor.top - menu.offsetHeight - 3 : anchor.bottom + 3) + 'px';
      if (menu.contains(doc.activeElement)) doc.activeElement?.scrollIntoView({ block: 'nearest' });
    };
    const close = (e: PointerEvent) => {
      if (holder.current?.contains(e.target as Node)) return;
      if ((e.target as Element).closest?.('canvas')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        triggerEl.focus({ preventScroll: true });
      }
      setOpen(false);
    };
    const dismiss = () => setOpen(false);
    const buttons = menu.querySelectorAll<HTMLButtonElement>('button:enabled');
    place();
    buttons[last.current ? buttons.length - 1 : 0]?.focus({ preventScroll: true });
    if (last.current) menu.scrollTop = menu.scrollHeight;
    last.current = false;
    doc.addEventListener('pointerdown', close, true);
    view.addEventListener('resize', place);
    view.addEventListener('blur', dismiss);
    return () => {
      doc.removeEventListener('pointerdown', close, true);
      view.removeEventListener('resize', place);
      view.removeEventListener('blur', dismiss);
    };
  }, [open]);
  function handleKey(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing || e.defaultPrevented) return;
    if (e.key === 'Tab' && open) {
      trigger.current?.focus();
      setOpen(false);
      e.stopPropagation();
      return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const peers = [
        ...(holder.current?.parentElement?.querySelectorAll<HTMLButtonElement>(
          ':scope > .ui-menu > button[aria-haspopup=menu]:enabled',
        ) ?? []),
      ].filter((el) => el.getClientRects().length);
      const i = peers.indexOf(trigger.current!);
      if (i < 0 || peers.length < 2) return;
      e.preventDefault();
      e.stopPropagation();
      const next = peers[(i + peers.length + (e.key === 'ArrowLeft' ? -1 : 1)) % peers.length]!;
      setOpen(false);
      next.focus();
      if (open) next.click();
      return;
    }
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    if (!open && (e.key === 'Home' || e.key === 'End')) return;
    e.preventDefault();
    e.stopPropagation();
    if (!open) {
      last.current = e.key === 'ArrowUp';
      setOpen(true);
      return;
    }
    const buttons = [
      ...holder.current!.querySelectorAll<HTMLButtonElement>('[role=menu] button:enabled'),
    ];
    const step = e.key === 'ArrowDown' ? 1 : -1;
    const index =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? buttons.length - 1
          : (buttons.indexOf(holder.current!.ownerDocument.activeElement as HTMLButtonElement) +
              step +
              buttons.length) %
            buttons.length;
    buttons[index]?.focus();
    buttons[index]?.scrollIntoView({ block: 'nearest' });
  }
  return (
    <div
      className="ui-menu"
      ref={holder}
      onKeyDown={handleKey}
      onMouseDown={(e) => {
        // WebKit blurs the focused item to the document body on a mouse
        // press. Keep focus inside until the real click (or drag-away).
        const target = (e.target as Element).closest('button');
        if (e.button !== 0 || !target || target.disabled) return;
        e.preventDefault();
        target.focus({ preventScroll: true });
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        type="button"
        ref={trigger}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        {label}
      </button>
      {open && (
        <div
          role="menu"
          id={id}
          aria-label={label}
          style={{
            position: 'fixed',
            right: 'auto',
            bottom: 'auto',
            maxWidth: 'calc(100vw - 8px)',
            overflowY: 'auto',
            overscrollBehavior: 'contain',
          }}
        >
          {items.map((item) => (
            <button
              key={item.label}
              title={item.label + (item.shortcut ? ' · ' + item.shortcut : '')}
              type="button"
              role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={item.checked}
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
                item.run();
              }}
            >
              {item.checked && <Check />}
              <span>{item.label}</span>
              <kbd>{item.shortcut}</kbd>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

type DialogHostProps = { title: string; children: ReactNode };
let DialogHost: ComponentType<DialogHostProps> = ({ children }) => <>{children}</>;
export function installDialogHost(host: ComponentType<DialogHostProps>) {
  DialogHost = host;
}

export function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <DialogHost title={title}>
      <dialog
        ref={ref}
        className="ui-dialog"
        aria-labelledby={id}
        onCancel={(e) => {
          // A controlled modal may decline closing while its host command is in flight.
          e.preventDefault();
          onClose();
        }}
        onClick={(e) => {
          if (e.target === ref.current) onClose();
        }}
      >
        <div>
          <div className="ui-dialog-bar">
            <strong id={id}>{title}</strong>
            <ToolButton label="关闭" compact icon={X} onClick={onClose} />
          </div>
          <div className="ui-dialog-content">{children}</div>
        </div>
      </dialog>
    </DialogHost>
  );
}
