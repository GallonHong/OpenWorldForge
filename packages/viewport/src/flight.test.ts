import { describe, expect, it } from 'vitest';
import { PerspectiveCamera } from 'three';
import { stepFlight } from './flight';

describe('perspective flight', () => {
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
    stepFlight(camera, new Set(['KeyE']), 10, 0.1);
    expect(camera.position.toArray()).toEqual([0, 1, 0]);
    stepFlight(camera, new Set(['KeyQ']), 10, 0.1);
    stepFlight(camera, new Set(['KeyW']), 10, 0.1);
    expect(camera.position.y).toBeCloseTo(Math.SQRT1_2);
    expect(camera.position.z).toBeCloseTo(-Math.SQRT1_2);
  });
  it('caps long frames, cancels opposite directions and applies shift', () => {
    const camera = new PerspectiveCamera();
    stepFlight(camera, new Set(['KeyS', 'KeyW', 'KeyQ', 'KeyE']), 8, 1);
    expect(camera.position.length()).toBe(0);
    stepFlight(camera, new Set(['KeyD', 'Shift']), 8, 5);
    expect(camera.position.x).toBeCloseTo(2.4);
  });
});
