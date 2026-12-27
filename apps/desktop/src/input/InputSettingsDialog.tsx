import { useEffect, useRef, useState } from 'react';
import { Dialog } from '@owf/ui';
import {
  actions,
  buildHint,
  buildPreset,
  cameraPreset,
  defaultInputSettings,
  flightActions,
  flightHint,
  getInputSettings,
  inputConflict,
  keyCode,
  keyLabel,
  saveInputSettings,
  slotActions,
  type BlockHit,
  type InputAction,
  type InputSettings,
} from '@owf/viewport';
import type { XYZ } from '@owf/client';
import './input-settings.css';

export function InputSettingsDialog({ onClose }: { onClose: () => void }) {
  const [s, set] = useState(() => getInputSettings());
  const [record, capture] = useState<InputAction>();
  const [error, report] = useState('');
  const conflict = inputConflict(s);
  function key(action: InputAction) {
    const listening = record === action;
    return (
      <button
        type="button"
        className="input-key"
        key={action}
        aria-label={'改键 · ' + actions[action]}
        aria-pressed={listening}
        onClick={() => capture(listening ? undefined : action)}
        onBlur={() => capture(undefined)}
        onKeyDown={(event) => {
          if (!listening || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          if (event.code !== 'Escape') {
            if (event.altKey || event.ctrlKey || event.metaKey) {
              report('请按一个按键，不要同时按 Ctrl 或 Alt。');
              return;
            }
            set({ ...s, keys: { ...s.keys, [action]: keyCode(event.code) } });
            report('');
          }
          capture(undefined);
        }}
      >
        {actions[action]}
        <kbd>{listening ? '请按键' : keyLabel(s.keys[action])}</kbd>
      </button>
    );
  }
  return (
    <Dialog title="视口与按键" onClose={onClose}>
      <div className="input-settings">
        <div className="input-scroll">
          <section>
            <div className="input-row">
              <strong>飞行</strong>
              <button aria-pressed={s.camera === 'mc'} onClick={() => set(cameraPreset(s, 'mc'))}>
                MC 飞行
              </button>
              <button aria-pressed={s.camera === 'ue'} onClick={() => set(cameraPreset(s, 'ue'))}>
                UE 飞行
              </button>
              <label>
                转向灵敏度{' '}
                <input
                  type="range"
                  min="0.2"
                  max="3"
                  step="0.1"
                  value={s.sensitivity}
                  onChange={(e) => set({ ...s, sensitivity: e.target.valueAsNumber })}
                />
                {s.sensitivity.toFixed(1)}
              </label>
            </div>
            <p>{flightHint(s)}。按住右键配合鼠标或移动键临时飞行。Esc 退出旁观。</p>
            <div className="input-keys">
              {flightActions.filter((a) => a !== 'boost' || s.camera === 'ue').map(key)}
              {key('spectator')}
              {key('release')}
            </div>
          </section>
          <section>
            <div className="input-row">
              <strong>建造</strong>
              <button
                aria-pressed={s.build === 'editor'}
                onClick={() => set(buildPreset(s, 'editor'))}
              >
                编辑器建造
              </button>
              <button aria-pressed={s.build === 'mc'} onClick={() => set(buildPreset(s, 'mc'))}>
                MC 建造
              </button>
            </div>
            <p>{buildHint(s)}。拖动右键只移动视角。</p>
            <div className="input-row">
              <label>
                左键
                <select
                  value={s.primary}
                  onChange={(e) =>
                    set({ ...s, primary: e.target.value as InputSettings['primary'] })
                  }
                >
                  <option value="tool">当前工具</option>
                  <option value="place">放置</option>
                  <option value="erase">拆除</option>
                </select>
              </label>
              <label>
                右键轻点
                <select
                  value={s.secondary}
                  onChange={(e) =>
                    set({ ...s, secondary: e.target.value as InputSettings['secondary'] })
                  }
                >
                  <option value="menu">菜单</option>
                  <option value="place">放置</option>
                  <option value="erase">拆除</option>
                </select>
              </label>
            </div>
            <div className="input-keys">
              {key('rotate')}
              {key('sample')}
              {slotActions.map(key)}
            </div>
          </section>
          <p>全工具通用　Alt + 左键拖动旋转 · 中键拖动平移 · 滚轮缩放 · 飞行时滚轮调速</p>
        </div>
        <div className="input-message" role="status" data-error={!!conflict || !!error}>
          {conflict ||
            error ||
            (record
              ? '按一下新键，Esc 取消本次改键。'
              : '点选按键后按新键。相机与建造预设可独立切换。')}
        </div>
        <div className="input-footer">
          <button
            onClick={() => {
              set(defaultInputSettings());
              report('');
            }}
          >
            恢复默认按键
          </button>
          <button onClick={onClose}>取消</button>
          <button
            className="input-apply"
            disabled={!!conflict || !!record}
            onClick={() => {
              try {
                saveInputSettings(s);
                onClose();
              } catch {
                report('无法保存按键，请检查本机存储。');
              }
            }}
          >
            应用按键
          </button>
        </div>
      </div>
    </Dialog>
  );
}
export type ViewportMenuProps = {
  x: number;
  y: number;
  hit: BlockHit | null;
  at: XYZ | null;
  items: { label: string; run: () => void; disabled?: boolean }[];
  onClose: () => void;
};
export function ViewportMenu({ x, y, at, hit, items, onClose }: ViewportMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    const menu = ref.current!;
    const rect = menu.getBoundingClientRect();
    menu.style.left = Math.max(4, Math.min(x, innerWidth - rect.width - 4)) + 'px';
    menu.style.top = Math.max(4, Math.min(y, innerHeight - rect.height - 4)) + 'px';
    const previous = document.activeElement;
    (menu.querySelector<HTMLButtonElement>('button:enabled') ?? menu).focus();
    const close = (e: Event) => {
      if (!menu.contains(e.target as Node)) latest.current();
    };
    const dismiss = () => latest.current();
    document.addEventListener('pointerdown', close, true);
    window.addEventListener('blur', dismiss);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      window.removeEventListener('blur', dismiss);
      if (previous instanceof HTMLElement && document.activeElement === document.body)
        previous.focus({ preventScroll: true });
    };
  }, [x, y]);
  return (
    <div
      role="menu"
      aria-label="视口菜单"
      ref={ref}
      tabIndex={-1}
      className="viewport-context"
      style={{ left: x, top: y }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault();
          onClose();
          return;
        }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const list = Array.from(ref.current!.querySelectorAll<HTMLButtonElement>('button:enabled'));
        const index = list.findIndex((b) => b === document.activeElement);
        list[(index + (e.key === 'ArrowUp' ? -1 : 1) + list.length) % list.length]?.focus();
      }}
    >
      {at && (
        <small>
          {hit ? '方块' : '工作面'} · {at.join(', ')}
        </small>
      )}
      {items.map((item) => (
        <button
          role="menuitem"
          key={item.label}
          disabled={item.disabled}
          onClick={() => {
            onClose();
            item.run();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
