export const actions = {
  forward: '前进',
  back: '后退',
  left: '左移',
  right: '右移',
  up: '上升',
  down: '下降',
  boost: '加速',
  spectator: '旁观飞行',
  release: '释放 / 收回鼠标',
  rotate: '旋转方块',
  sample: '吸取方块',
  slot1: '槽 1',
  slot2: '槽 2',
  slot3: '槽 3',
  slot4: '槽 4',
  slot5: '槽 5',
  slot6: '槽 6',
  slot7: '槽 7',
  slot8: '槽 8',
  slot9: '槽 9',
} as const;
export type InputAction = keyof typeof actions;
export type InputSettings = {
  camera: 'mc' | 'ue';
  build: 'editor' | 'mc';
  keys: Record<InputAction, string>;
  primary: 'tool' | 'erase' | 'place';
  secondary: 'menu' | 'erase' | 'place';
  sensitivity: number;
  menuModifier?: 'Ctrl' | 'Alt';
  eraseModifier?: 'Shift' | 'Ctrl';
  // Active fields keep the old wire layout. Only store deviations of the inactive preset.
  otherCamera?: { keys: Partial<Record<InputAction, string>>; sensitivity: number };
  otherBuild?: Pick<InputSettings, 'primary' | 'secondary' | 'menuModifier' | 'eraseModifier'> & {
    keys: Partial<Record<InputAction, string>>;
  };
};
export const flightActions: InputAction[] = [
  'forward',
  'back',
  'left',
  'right',
  'up',
  'down',
  'boost',
];
export const slotActions: InputAction[] = [
  'slot1',
  'slot2',
  'slot3',
  'slot4',
  'slot5',
  'slot6',
  'slot7',
  'slot8',
  'slot9',
];
export function defaultInputSettings(): InputSettings {
  return {
    camera: 'mc',
    build: 'editor',
    primary: 'tool',
    secondary: 'menu',
    sensitivity: 1,
    keys: {
      forward: 'KeyW',
      back: 'KeyS',
      left: 'KeyA',
      right: 'KeyD',
      up: 'Space',
      down: 'Shift',
      boost: '',
      spectator: 'F8',
      release: 'Tab',
      rotate: 'KeyR',
      sample: 'KeyI',
      slot1: 'Digit1',
      slot2: 'Digit2',
      slot3: 'Digit3',
      slot4: 'Digit4',
      slot5: 'Digit5',
      slot6: 'Digit6',
      slot7: 'Digit7',
      slot8: 'Digit8',
      slot9: 'Digit9',
    },
  };
}
const cameraKeys: InputAction[] = [...flightActions, 'spectator', 'release'];
const buildingKeys: InputAction[] = ['sample', 'rotate', ...slotActions];
function cameraDefaults(camera: InputSettings['camera']) {
  const keys = defaultInputSettings().keys;
  if (camera === 'ue') Object.assign(keys, { up: 'KeyE', down: 'KeyQ', boost: 'Shift' });
  return keys;
}
function deviations(s: InputSettings, names: InputAction[], defaults: InputSettings['keys']) {
  const changed: Partial<InputSettings['keys']> = {};
  for (const a of names) if (s.keys[a] !== defaults[a]) changed[a] = s.keys[a];
  return changed;
}
export function cameraPreset(
  s: InputSettings,
  camera: InputSettings['camera'],
  reset = false,
): InputSettings {
  if (!reset && camera === s.camera) return s;
  const saved = reset ? undefined : s.otherCamera;
  const defaults = cameraDefaults(camera);
  const keys = { ...s.keys };
  for (const a of cameraKeys)
    keys[a] = typeof saved?.keys?.[a] === 'string' ? saved.keys[a]! : defaults[a];
  const changed = deviations(s, cameraKeys, cameraDefaults(s.camera));
  const otherCamera = reset
    ? s.otherCamera
    : Object.keys(changed).length || s.sensitivity !== 1
      ? { keys: changed, sensitivity: s.sensitivity }
      : undefined;
  return {
    ...s,
    camera,
    keys,
    sensitivity: typeof saved?.sensitivity === 'number' ? saved.sensitivity : 1,
    otherCamera,
  };
}
export function buildPreset(
  s: InputSettings,
  build: InputSettings['build'],
  reset = false,
): InputSettings {
  if (!reset && build === s.build) return s;
  const saved = reset ? undefined : s.otherBuild;
  const defaults = defaultInputSettings().keys;
  const keys = { ...s.keys };
  for (const a of buildingKeys)
    keys[a] = typeof saved?.keys?.[a] === 'string' ? saved.keys[a]! : defaults[a];
  const changed = deviations(s, buildingKeys, defaults);
  const { primary, secondary, menuModifier, eraseModifier } = s;
  const otherBuild = reset
    ? s.otherBuild
    : Object.keys(changed).length ||
        primary !== (s.build === 'editor' ? 'tool' : 'erase') ||
        secondary !== (s.build === 'editor' ? 'menu' : 'place') ||
        menuModifier ||
        eraseModifier
      ? { keys: changed, primary, secondary, menuModifier, eraseModifier }
      : undefined;
  return {
    ...s,
    keys,
    build,
    otherBuild,
    primary: saved?.primary ?? (build === 'editor' ? 'tool' : 'erase'),
    secondary: saved?.secondary ?? (build === 'editor' ? 'menu' : 'place'),
    menuModifier: saved?.menuModifier,
    eraseModifier: saved?.eraseModifier,
  };
}
export const keyCode = (code: string) => (/^Shift(Left|Right)$/.test(code) ? 'Shift' : code);
export const keyLabel = (code: string) =>
  code === 'Space' ? '空格' : code.replace(/(^|\+)(Key|Digit)/, '$1');
const reserved = new Set(['KeyB', 'KeyT', 'KeyV', 'KeyQ', 'KeyP', 'KeyZ', 'KeyF', 'KeyG', 'KeyL']);
export function inputConflict(s: InputSettings) {
  if (
    !s ||
    !['ue', 'mc'].includes(s.camera) ||
    !['editor', 'mc'].includes(s.build) ||
    !s.keys ||
    !['tool', 'place', 'erase'].includes(s.primary) ||
    !['menu', 'place', 'erase'].includes(s.secondary) ||
    (s.menuModifier !== undefined && !['Ctrl', 'Alt'].includes(s.menuModifier)) ||
    (s.eraseModifier !== undefined && !['Shift', 'Ctrl'].includes(s.eraseModifier)) ||
    !Number.isFinite(s.sensitivity) ||
    s.sensitivity < 0.2 ||
    s.sensitivity > 3
  )
    return '按键配置无效，请恢复默认。';
  if (s.primary === s.secondary) return '左右键不能执行同一建造动作。';
  const seen = new Map<string, InputAction>();
  for (const a of Object.keys(actions) as InputAction[]) {
    const code = s.keys[a];
    if (a === 'boost' && s.camera === 'mc') {
      if (code !== '') return 'MC 飞行不使用加速键。';
      continue;
    }
    if (
      typeof code !== 'string' ||
      !/^(Key[A-Z]|Digit\d|Arrow(Up|Down|Left|Right)|Space|Shift|F[1-9]|Tab|Ctrl\+Key[A-Z])$/.test(
        code,
      ) ||
      (code.startsWith('Ctrl+') &&
        (flightActions.includes(a) || /^Ctrl\+Key[ACFHLNOPRSTUVWXYZ]$/.test(code))) ||
      (code === 'Tab' && a !== 'release') ||
      (code === 'Shift' && !flightActions.includes(a)) ||
      (code === 'Space' && !flightActions.includes(a)) ||
      ['F1', 'F5', 'F6'].includes(code)
    )
      return actions[a] + ' 的按键不可用，请换一个。';
    if (
      !flightActions.includes(a) &&
      (reserved.has(code) || (a === 'spectator' && code.startsWith('Digit')))
    )
      return keyLabel(code) + ' 已用于编辑器快捷键，请换一个。';
    const same = seen.get(code);
    if (same)
      return (
        actions[same] +
        ' 与' +
        actions[a] +
        ' 都使用 ' +
        keyLabel(code) +
        '，在' +
        (flightActions.includes(a) && flightActions.includes(same) ? '飞行时' : '旁观或建造时') +
        '会同时触发，请换一个。'
      );
    seen.set(code, a);
  }
}
const storage = 'owf.viewport.input.v1';
function read(): InputSettings {
  try {
    const v = JSON.parse(localStorage.getItem(storage) ?? 'null');
    if (v && !inputConflict(v)) return v;
  } catch {
    /* Missing or malformed settings never prevent the editor from starting. */
  }
  return defaultInputSettings();
}
let settings = read();
const listeners = new Set<() => void>();
export function getInputSettings() {
  return settings;
}
export function subscribeInputSettings(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function saveInputSettings(next: InputSettings) {
  const reason = inputConflict(next);
  if (reason) throw Error(reason);
  const value = JSON.stringify(next);
  localStorage.setItem(storage, value);
  settings = JSON.parse(value);
  for (const listener of listeners) listener();
}
export function flightHint(s = getInputSettings()) {
  const k = s.keys;
  return (
    [k.forward, k.left, k.back, k.right].map(keyLabel).join('') +
    ' 移动 · ' +
    keyLabel(k.up) +
    ' 上升 · ' +
    keyLabel(k.down) +
    ' 下降' +
    (s.camera === 'ue' ? ' · ' + keyLabel(k.boost) + ' 加速' : '')
  );
}
export function buildHint(s = getInputSettings()) {
  const labels = { tool: '当前工具', place: '放置', erase: '拆除', menu: '菜单' };
  return (
    '左键' +
    labels[s.primary] +
    ' · 右键' +
    labels[s.secondary] +
    (s.primary === 'tool' ? ' · ' + (s.eraseModifier ?? 'Shift') + ' 擦除' : '') +
    (s.secondary !== 'menu' ? ' · ' + (s.menuModifier ?? 'Ctrl') + '+右键菜单' : '') +
    ' · 中键取样 · ' +
    keyLabel(s.keys.rotate) +
    ' 旋转'
  );
}
