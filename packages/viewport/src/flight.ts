import { Euler, MathUtils, PerspectiveCamera, Vector3 } from 'three';

export const speeds = [1, 2, 4, 8, 16, 32] as const;
const movement = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE']);
const up = new Vector3(0, 1, 0);
const limit = Math.PI / 2 - 0.015;

export function stepFlight(
  camera: PerspectiveCamera,
  keys: ReadonlySet<string>,
  speed: number,
  dt: number,
) {
  const key = (code: string) => Number(keys.has(code));
  const velocity = new Vector3(key('KeyD') - key('KeyA'), 0, key('KeyS') - key('KeyW'))
    .applyQuaternion(camera.quaternion)
    .addScaledVector(up, key('KeyE') - key('KeyQ'));
  const boost = keys.has('Shift') ? 3 : 1;
  camera.position.addScaledVector(
    velocity.normalize(),
    speed * boost * MathUtils.clamp(dt, 0, 0.1),
  );
}

export function attachFlight(
  canvas: HTMLCanvasElement,
  camera: PerspectiveCamera,
  options: {
    available: () => boolean;
    update: () => void;
    onFlight: (active: boolean) => void;
    onSpeed: (index: number) => void;
  },
) {
  const keys = new Set<string>();
  const angles = new Euler(0, 0, 0, 'YXZ');
  let speed = 3;
  let pointer: number | null = null;
  let frame = 0;
  let last = 0;
  let x = 0,
    y = 0;
  function stop() {
    if (pointer === null) return;
    const id = pointer;
    pointer = null;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    cancelAnimationFrame(frame);
    frame = 0;
    keys.clear();
    options.onFlight(false);
  }
  function tick(now: number) {
    frame = 0;
    if (pointer === null || keys.size === Number(keys.has('Shift'))) return;
    stepFlight(camera, keys, speeds[speed]!, (now - last) / 1000);
    last = now;
    options.update();
    frame = requestAnimationFrame(tick);
  }
  function keydown(e: KeyboardEvent) {
    if (pointer === null) return;
    // Flight has priority over the editor's Q tool and other single-key commands.
    e.stopPropagation();
    if (e.code === 'Escape') {
      e.preventDefault();
      stop();
      return;
    }
    if (e.key === 'Shift') keys.add('Shift');
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey || !movement.has(e.code)) return;
    e.preventDefault();
    keys.add(e.code);
    if (!frame) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }
  function keyup(e: KeyboardEvent) {
    if (!e.shiftKey) keys.delete('Shift');
    keys.delete(e.code);
  }
  function begin(e: PointerEvent) {
    if (e.button !== 2 || e.buttons !== 2 || !options.available() || !e.isPrimary) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    pointer = e.pointerId;
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(pointer);
    angles.setFromQuaternion(camera.quaternion, 'YXZ');
    x = e.clientX;
    y = e.clientY;
    if (e.shiftKey) keys.add('Shift');
    options.onFlight(true);
  }
  function move(e: PointerEvent) {
    if (e.pointerId !== pointer) return;
    if (!(e.buttons & 2)) return stop();
    angles.y -= (e.clientX - x) * 0.004;
    angles.x = MathUtils.clamp(angles.x - (e.clientY - y) * 0.004, -limit, limit);
    angles.z = 0;
    x = e.clientX;
    y = e.clientY;
    camera.quaternion.setFromEuler(angles);
    options.update();
  }
  function end(e: PointerEvent) {
    if (pointer === e.pointerId) stop();
  }
  function setSpeed(index: number) {
    speed = MathUtils.clamp(Math.round(index), 0, speeds.length - 1);
    options.onSpeed(speed);
  }
  function wheel(e: WheelEvent) {
    if (pointer === null) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    setSpeed(speed - Math.sign(e.deltaY));
  }
  const abort = new AbortController();
  const capture = { signal: abort.signal, capture: true };
  canvas.addEventListener('pointerdown', begin, capture);
  canvas.addEventListener('pointermove', move, capture);
  canvas.addEventListener('pointerup', end, capture);
  canvas.addEventListener('pointercancel', end, capture);
  canvas.addEventListener('lostpointercapture', end, capture);
  canvas.addEventListener('wheel', wheel, { ...capture, passive: false });
  canvas.addEventListener('blur', stop, capture);
  document.addEventListener('visibilitychange', stop, capture);
  window.addEventListener('blur', stop, { signal: abort.signal });
  window.addEventListener('keydown', keydown, capture);
  window.addEventListener('keyup', keyup, capture);
  return {
    stop,
    setSpeed,
    dispose() {
      stop();
      abort.abort();
    },
  };
}
