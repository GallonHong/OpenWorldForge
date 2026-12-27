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
  const [query, search] = useState('');
  const needle = query.trim().toLowerCase();
  const defaults = cameraPreset(defaultInputSettings(), s.camera);
  const matches = (a: InputAction) =>
    !needle ||
    actions[a].toLowerCase().includes(needle) ||
    keyLabel(s.keys[a]).toLowerCase().includes(needle);
  function setKey(a: InputAction, code: string) {
    set({ ...s, keys: { ...s.keys, [a]: code } });
    report('');
    capture(undefined);
  }
  function resetFlight() {
    const preset = cameraPreset(s, s.camera, true);
    set({
      ...preset,
      sensitivity: 1,
      keys: { ...preset.keys, spectator: defaults.keys.spectator, release: defaults.keys.release },
    });
    report('');
  }
  function key(action: InputAction) {
    const listening = record === action;
    if (!matches(action) && !listening) return null;
    return (
      <div className="input-binding" key={action}>
        <button
          type="button"
          className="input-key"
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
              if (/^Control(Left|Right)$/.test(event.code)) return;
              if (
                event.altKey ||
                event.metaKey ||
                (event.shiftKey && keyCode(event.code) !== 'Shift')
              ) {
                report('移动键使用单键。其余动作可以使用 Ctrl 加字母键。');
                return;
              }
              setKey(action, (event.ctrlKey ? 'Ctrl+' : '') + keyCode(event.code));
            }
            capture(undefined);
          }}
        >
          {actions[action]}
          <kbd>{listening ? '请按键' : keyLabel(s.keys[action])}</kbd>
        </button>
        {s.keys[action] !== defaults.keys[action] && (
          <button
            type="button"
            aria-label={'恢复此项 · ' + actions[action]}
            title={'恢复为 ' + keyLabel(defaults.keys[action])}
            onClick={() => setKey(action, defaults.keys[action])}
          >
            ↺
          </button>
        )}
      </div>
    );
  }
  return (
    <Dialog title="视口与按键" onClose={onClose}>
      <div className="input-settings">
        <div className="input-filter">
          <input
            type="search"
            aria-label="搜索动作或按键"
            placeholder="搜索动作或按键，如 前进、F8"
            value={query}
            onChange={(ev) => search(ev.target.value)}
          />
          {!!query && (
            <button type="button" onClick={() => search('')}>
              清除
            </button>
          )}
        </div>
        <div className="input-scroll">
          <section>
            <div className="input-row">
              <strong>飞行</strong>
              <button onClick={resetFlight}>恢复飞行预设</button>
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
                onClick={() => {
                  set(buildPreset(s, s.build, true));
                  report('');
                }}
              >
                恢复建造预设
              </button>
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
            <p>{buildHint(s)}。拖动右键只移动视角。切换飞行或建造预设会保留各自改键。</p>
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
              {s.primary === 'tool' && (
                <label>
                  临时擦除
                  <select
                    aria-label="临时擦除组合"
                    value={s.eraseModifier ?? 'Shift'}
                    onChange={(e) =>
                      set({ ...s, eraseModifier: e.target.value as 'Ctrl' | 'Shift' })
                    }
                  >
                    <option value="Shift">Shift + 左键</option>
                    <option value="Ctrl">Ctrl + 左键</option>
                  </select>
                </label>
              )}
              {s.secondary !== 'menu' && (
                <label>
                  快捷菜单
                  <select
                    aria-label="快捷菜单组合"
                    value={s.menuModifier ?? 'Ctrl'}
                    onChange={(e) => set({ ...s, menuModifier: e.target.value as 'Ctrl' | 'Alt' })}
                  >
                    <option value="Ctrl">Ctrl + 右键</option>
                    <option value="Alt">Alt + 右键</option>
                  </select>
                </label>
              )}
            </div>
            <div className="input-keys">
              {key('rotate')}
              {key('sample')}
              {slotActions.map(key)}
            </div>
          </section>
          {!!needle &&
            !(Object.keys(actions) as InputAction[]).some(
              (a) => matches(a) && (a !== 'boost' || s.camera === 'ue'),
            ) && <p>没有匹配的按键，请换个关键词。</p>}
          <p>全工具通用　Alt + 左键拖动旋转 · 中键拖动平移 · 滚轮缩放 · 飞行时滚轮调速</p>
        </div>
        <div className="input-message" role="status" data-error={!!conflict || !!error}>
          {conflict ||
            error ||
            (record
              ? '按一下新键，Esc 取消本次改键。'
              : '点选后按新键。建造等动作可用 Ctrl 加字母，移动只用单键。')}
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
    const owner = menu.ownerDocument,
      view = owner.defaultView ?? window;
    const place = () => {
      const rect = menu.getBoundingClientRect();
      menu.style.left = Math.max(4, Math.min(x, view.innerWidth - rect.width - 4)) + 'px';
      menu.style.top = Math.max(4, Math.min(y, view.innerHeight - rect.height - 4)) + 'px';
    };
    place();
    const previous = owner.activeElement;
    (menu.querySelector<HTMLButtonElement>('button:enabled') ?? menu).focus();
    const close = (e: Event) => {
      const target = e.target as Element;
      if (menu.contains(target)) return;
      if (target.closest?.('canvas')) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      latest.current();
    };
    const dismiss = () => latest.current();
    owner.addEventListener('pointerdown', close, true);
    view.addEventListener('blur', dismiss);
    view.addEventListener('resize', place);
    return () => {
      owner.removeEventListener('pointerdown', close, true);
      view.removeEventListener('blur', dismiss);
      view.removeEventListener('resize', place);
      if (previous instanceof HTMLElement && owner.activeElement === owner.body)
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
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault();
          onClose();
          return;
        }
        if (!['Home', 'End', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
        e.preventDefault();
        const list = Array.from(ref.current!.querySelectorAll<HTMLButtonElement>('button:enabled'));
        if (e.key === 'Home' || e.key === 'End') {
          list.at(e.key === 'Home' ? 0 : -1)?.focus();
          return;
        }
        const index = list.findIndex((b) => b === ref.current!.ownerDocument.activeElement);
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
