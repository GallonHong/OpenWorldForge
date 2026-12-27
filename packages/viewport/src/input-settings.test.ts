import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  defaultInputSettings,
  buildPreset,
  cameraPreset,
  keyCode,
  inputConflict,
  saveInputSettings,
  getInputSettings,
  subscribeInputSettings,
  flightHint,
  buildHint,
} from './input-settings';
import { TerrainTrail } from './terrain-trail';
import { decodeSelection } from './smart-selection';

describe('independent viewport profiles', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('preserves build settings through projection and camera profile changes', () => {
    const base = defaultInputSettings();
    expect([base.camera, base.build]).toEqual(['mc', 'editor']);
    expect(flightHint(base)).toContain('空格 上升');
    const mc = buildPreset(base, 'mc');
    mc.keys.rotate = 'KeyO';
    const ue = cameraPreset(mc, 'ue');
    expect(inputConflict(ue)).toBeUndefined();
    expect(buildHint(ue)).toContain('Ctrl+右键菜单');
    expect(ue.keys.rotate).toBe('KeyO');
    expect(ue.keys.boost).toBe('Shift');
    expect(cameraPreset(ue, 'mc')).toEqual(mc);
    expect(keyCode('ShiftRight')).toBe('Shift');
  });
  it('recalls independent bindings, mouse modifiers and camera sensitivity after reloading', () => {
    const initial = defaultInputSettings();
    initial.keys.up = 'KeyU';
    initial.keys.rotate = 'KeyJ';
    initial.sensitivity = 1.5;
    initial.eraseModifier = 'Ctrl';
    const alt = buildPreset(cameraPreset(initial, 'ue'), 'mc');
    alt.keys.up = 'KeyM';
    alt.keys.sample = 'KeyO';
    alt.menuModifier = 'Alt';
    expect(inputConflict(alt)).toBeUndefined();
    const restored = buildPreset(cameraPreset(JSON.parse(JSON.stringify(alt)), 'mc'), 'editor');
    expect(restored.keys).toEqual(initial.keys);
    expect(restored.sensitivity).toBe(1.5);
    expect(restored.eraseModifier).toBe('Ctrl');
    expect(cameraPreset(restored, 'mc')).toBe(restored);
    expect(buildPreset(restored, 'editor')).toBe(restored);
    const reset = buildPreset(cameraPreset(restored, 'mc', true), 'editor', true);
    expect(reset.keys).toEqual(defaultInputSettings().keys);
    expect(reset.eraseModifier).toBeUndefined();
    const reloaded = cameraPreset(buildPreset(reset, 'mc'), 'ue');
    expect(reloaded.keys).toEqual(alt.keys);
    expect(reloaded.menuModifier).toBe('Alt');
  });
  it('checks for actual binding conflicts when switching active profiles', () => {
    const start = defaultInputSettings();
    start.keys.up = 'KeyJ';
    const ue = cameraPreset(start, 'ue');
    ue.keys.rotate = 'KeyJ';
    expect(inputConflict(ue)).toBeUndefined();
    expect(inputConflict(cameraPreset(ue, 'mc'))).toContain('上升 与旋转方块');
  });
  it('blocks ambiguous keys before persistence and publishes a complete valid snapshot on change', () => {
    const storage = { setItem: vi.fn() };
    vi.stubGlobal('localStorage', storage);
    const listener = vi.fn();
    const off = subscribeInputSettings(listener);
    const base = defaultInputSettings();
    for (const bad of ['Escape', 'KeyW', 'KeyB', 'Tab', 'Shift', 'Digit1']) {
      expect(() => saveInputSettings({ ...base, keys: { ...base.keys, rotate: bad } })).toThrow();
    }
    expect(() => saveInputSettings({ ...base, primary: 'erase', secondary: 'erase' })).toThrow();
    expect(storage.setItem).not.toHaveBeenCalled();
    const next = cameraPreset(base, 'ue');
    saveInputSettings(next);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getInputSettings()).toEqual(next);
    off();
    saveInputSettings(defaultInputSettings());
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
it('reads depth-tested IDs across negative pages, preserves slot zero and de-duplicates layers', () => {
  const cells = decodeSelection(
    Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 255, 0, 16, 0, 255, 0x21, 0x23, 0, 255),
    [{ at: [-1, -1, -1] }, { at: [-1, -1, -1] }, { at: [4, -1, 6] }],
  );
  expect(cells).toEqual([
    [-16, -16, -16],
    [65, -14, 99],
  ]);
  expect(() => decodeSelection(Uint8Array.of(0, 255, 255, 255), [])).toThrow('视口');
});
it('carries unfinished spacing over event boundaries and retains the last endpoint', () => {
  const a = new TerrainTrail([-2, -2], 3),
    b = new TerrainTrail([-2, -2], 3);
  a.add([1, -2]);
  b.add([-0.5, -2]);
  b.add([0, -2]);
  b.add([1, -2]);
  expect(a.finish([1, 0.5])).toEqual(b.finish([1, 0.5]));
  expect(a.samples).toEqual([
    [-2, -2],
    [-1, -2],
    [0, -2],
    [1, -2],
    [1, -1],
    [1, 0],
    [1, 0.5],
  ]);
  expect(new TerrainTrail([2, 3], 2).finish([2, 3])).toEqual([[2, 3]]);
  expect(() => new TerrainTrail([0, 0], 1).finish([1000000, 0])).toThrow('4,096');
});
