import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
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
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!holder.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    holder.current?.querySelector<HTMLButtonElement>('[role=menu] button:enabled')?.focus();
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  function handleKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && open) {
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
          : (buttons.indexOf(document.activeElement as HTMLButtonElement) + step + buttons.length) %
            buttons.length;
    buttons[index]?.focus();
  }
  return (
    <div
      className="ui-menu"
      ref={holder}
      onKeyDown={handleKey}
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
        <div role="menu" id={id} aria-label={label}>
          {items.map((item) => (
            <button
              key={item.label}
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
  );
}
