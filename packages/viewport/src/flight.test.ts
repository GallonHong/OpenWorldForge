import { describe, expect, it } from 'vitest';
import { PerspectiveCamera } from 'three';
import { stepFlight } from './flight';
import { cameraPreset, defaultInputSettings } from './input-settings';
const ue = cameraPreset(defaultInputSettings(), 'ue').keys;

describe('perspective flight', () => {
  it('uses MC up/down by default, without Shift boost or UE up/down', () => {
    const c = new PerspectiveCamera();
    stepFlight(c, new Set(['Space']), 10, 0.1);
    expect(c.position.y).toBeCloseTo(1);
    stepFlight(c, new Set(['Shift']), 10, 0.1);
    stepFlight(c, new Set(['KeyE']), 10, 0.1);
    expect(c.position.y).toBeCloseTo(0);
    stepFlight(c, new Set(['Shift', 'KeyW']), 10, 0.1);
    expect(c.position.length()).toBeCloseTo(1);
    expect(c.position.y).toBeLessThan(0);
  });
  it('keeps diagonal travel normalized and independent of frame interval', () => {
    for (const fps of [30, 60, 144]) {
      const camera = new PerspectiveCamera();
      const keys = new Set(['KeyW', 'KeyD']);
      for (let i = 0; i < fps; i++) stepFlight(camera, keys, 8, 1 / fps);
      expect(camera.position.length()).toBeCloseTo(8);
      expect(camera.position.z).toBeCloseTo(-camera.position.x);
    }
  });
  it('uses camera forward and world up, even with a pitched camera', () => {
    const camera = new PerspectiveCamera();
    camera.rotation.x = Math.PI / 4;
    stepFlight(camera, new Set(['KeyE']), 10, 0.1, ue);
    expect(camera.position.toArray()).toEqual([0, 1, 0]);
    stepFlight(camera, new Set(['KeyQ']), 10, 0.1, ue);
    stepFlight(camera, new Set(['KeyW']), 10, 0.1);
    expect(camera.position.y).toBeCloseTo(Math.SQRT1_2);
    expect(camera.position.z).toBeCloseTo(-Math.SQRT1_2);
  });
  it('caps long frames, cancels opposite directions and applies shift', () => {
    const camera = new PerspectiveCamera();
    stepFlight(camera, new Set(['KeyS', 'KeyW', 'KeyQ', 'KeyE']), 8, 1, ue);
    expect(camera.position.length()).toBe(0);
    stepFlight(camera, new Set(['KeyD', 'Shift']), 8, 5, ue);
    expect(camera.position.x).toBeCloseTo(2.4);
  });
});
