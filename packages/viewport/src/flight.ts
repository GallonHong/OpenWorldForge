import { Euler, MathUtils, PerspectiveCamera, Vector3 } from 'three';
import {
  flightActions,
  getInputSettings,
  keyCode,
  subscribeInputSettings,
  type InputSettings,
} from './input-settings';
export const speeds = [1, 2, 4, 8, 16, 32] as const;
const up = new Vector3(0, 1, 0);
const limit = Math.PI / 2 - 0.015;
export function stepFlight(
  camera: PerspectiveCamera,
  keys: ReadonlySet<string>,
  speed: number,
  dt: number,
  bindings: InputSettings['keys'] = getInputSettings().keys,
) {
  const key = (code: string) => Number(!!code && keys.has(code));
  const velocity = new Vector3(
    key(bindings.right) - key(bindings.left),
    0,
    key(bindings.back) - key(bindings.forward),
  )
    .applyQuaternion(camera.quaternion)
    .addScaledVector(up, key(bindings.up) - key(bindings.down));
  camera.position.addScaledVector(
    velocity.normalize(),
    speed * (key(bindings.boost) ? 3 : 1) * MathUtils.clamp(dt, 0, 0.1),
  );
}
const views = new Set<HTMLCanvasElement>();
function ownsKeyboard(canvas: HTMLCanvasElement, e: KeyboardEvent) {
  const el = e.target as HTMLElement | null;
  if (el?.closest?.('input,select,textarea,[role=menu],[contenteditable=true]')) return false;
  const owner = canvas.ownerDocument ?? document;
  const modal = owner.querySelectorAll?.('dialog:modal');
  const top = modal?.item(modal.length - 1);
  if (top && !top.contains(canvas)) return false;
  if (owner.activeElement && views.has(owner.activeElement as HTMLCanvasElement))
    return owner.activeElement === canvas;
  const list = [...views].filter((v) => v.ownerDocument === canvas.ownerDocument).reverse();
  return (
    list.find(
      (c) =>
        (!top || top.contains(c)) && c.clientWidth && c.clientHeight && c.isConnected !== false,
    ) === canvas
  );
}
export function attachFlight(
  canvas: HTMLCanvasElement,
  camera: PerspectiveCamera,
  options: {
    perspective: () => boolean;
    activate: () => void;
    update: () => void;
    onFlight: (active: boolean) => void;
    onSpeed: (index: number) => void;
    onSpectator?: (active: boolean, released: boolean) => void;
    tap: (event: PointerEvent) => void;
    shortcut: (code: string) => boolean;
    interrupt: () => boolean;
  },
) {
  const keys = new Set<string>();
  const held = new Set<string>();
  const angles = new Euler(0, 0, 0, 'YXZ');
  let speed = 3,
    frame = 0,
    last = 0;
  let dwell: ReturnType<typeof setTimeout> | undefined;
  let right:
    | {
        id: number;
        x: number;
        y: number;
        pressed: number;
        moved: boolean;
        ctrl: boolean;
        alt: boolean;
      }
    | undefined;
  let active = false,
    spectator = false,
    released = false,
    locked = false;
  let lookX = 0,
    lookY = 0;
  let cross: HTMLDivElement | undefined;
  function hint(text: string) {
    if (!aim() || !text) {
      cross?.querySelector('[data-viewport-hint]')?.remove();
      return;
    }
    marker();
    if (!cross) return;
    let label = cross.querySelector<HTMLDivElement>('[data-viewport-hint]');
    if (!label) {
      label = owner.createElement('div');
      label.dataset.viewportHint = '';
      label.style.cssText =
        'position:absolute;top:24px;left:50%;transform:translateX(-50%);padding:3px 7px;max-width:min(270px,55vw);width:max-content;box-sizing:border-box;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;color:#f7fbff;background:#10202bd9;border-radius:4px;font:12px/1.5 system-ui';
      cross.append(label);
    }
    if (label.textContent !== text) label.textContent = text;
  }
  const abort = new AbortController(),
    capture = { signal: abort.signal, capture: true };
  let owner = canvas.ownerDocument ?? document;
  let controlsWindow = owner.defaultView ?? window;
  let bindings = new AbortController();
  views.add(canvas);
  function claim() {
    views.delete(canvas);
    views.add(canvas);
  }
  function aim() {
    return spectator && !released;
  }
  function marker() {
    if (!canvas.dataset) return;
    canvas.dataset.spectator = spectator ? (released ? 'released' : 'active') : 'off';
    if (!aim()) {
      cross?.remove();
      cross = undefined;
      return;
    }
    if (!cross) {
      cross = owner.createElement('div');
      cross.setAttribute('aria-hidden', 'true');
      cross.dataset.viewportReticle = '';
      cross.style.cssText =
        'position:fixed;z-index:40;pointer-events:none;width:17px;height:17px;transform:translate(-50%,-50%);filter:drop-shadow(0 0 2px black);background:linear-gradient(white,white) center/100% 2px no-repeat,linear-gradient(white,white) center/2px 100% no-repeat';
      (canvas.closest('dialog') ?? owner.body).append(cross);
    }
    const r = canvas.getBoundingClientRect();
    cross.style.left = r.left + r.width / 2 + 'px';
    cross.style.top = r.top + r.height / 2 + 'px';
  }
  function unlock() {
    locked = false;
    if (owner.pointerLockElement === canvas) owner.exitPointerLock?.();
  }
  function lock() {
    // WebViews without pointer lock still support look while over the viewport.
    try {
      void canvas.requestPointerLock?.()?.catch(() => {});
    } catch {
      /* unsupported host */
    }
  }
  function change(value: boolean) {
    if (!value) {
      if (frame)
        (controlsWindow.cancelAnimationFrame?.bind(controlsWindow) ?? cancelAnimationFrame)(frame);
      frame = 0;
      keys.clear();
    }
    if (active === value) return;
    if (value) {
      options.activate();
      angles.setFromQuaternion(camera.quaternion, 'YXZ');
    }
    active = value;
    options.onFlight(value);
  }
  function releaseRight() {
    clearTimeout(dwell);
    dwell = undefined;
    const id = right?.id;
    right = undefined;
    if (id !== undefined && canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  }
  function stop() {
    const was = spectator;
    spectator = released = false;
    releaseRight();
    change(false);
    held.clear();
    if (was) {
      unlock();
      marker();
      options.onSpectator?.(false, false);
    }
  }
  function release(value: boolean) {
    if (!spectator || value === released) return;
    options.interrupt();
    releaseRight();
    held.clear();
    released = value;
    if (value) {
      unlock();
      change(false);
    } else {
      canvas.focus({ preventScroll: true });
      change(true);
      lock();
    }
    marker();
    options.onSpectator?.(true, released);
  }
  function setSpectator(value: boolean) {
    if (!value) {
      stop();
      return;
    }
    if (spectator) {
      release(false);
      return;
    }
    stop();
    options.interrupt();
    claim();
    canvas.focus({ preventScroll: true });
    spectator = true;
    change(true);
    marker();
    lock();
    options.onSpectator?.(true, false);
  }
  function tick(now: number) {
    frame = 0;
    if (!active || !keys.size) return;
    stepFlight(camera, keys, speeds[speed]!, (now - last) / 1000);
    last = now;
    options.update();
    frame = controlsWindow.requestAnimationFrame?.(tick) ?? requestAnimationFrame(tick);
  }
  function moveKeys() {
    if (right) right.moved = true;
    if (!active) change(true);
    for (const code of held) keys.add(code);
    if (!frame) {
      last = performance.now();
      frame = controlsWindow.requestAnimationFrame?.(tick) ?? requestAnimationFrame(tick);
    }
  }
  function consume(e: Event) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  function keydown(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing || !ownsKeyboard(canvas, e)) return;
    const code = keyCode(e.code),
      k = getInputSettings().keys;
    if (code === 'Escape') {
      const interrupted = options.interrupt();
      if (spectator || right || active || interrupted) {
        consume(e);
        stop();
      }
      return;
    }
    if (e.altKey) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const binding = ctrl ? 'Ctrl+' + code : code;
    if (binding === k.spectator && !e.shiftKey) {
      consume(e);
      if (!e.repeat) setSpectator(!spectator);
      return;
    }
    if (
      spectator &&
      released &&
      owner.activeElement &&
      owner.activeElement !== canvas &&
      owner.activeElement !== owner.body &&
      binding === k.release
    )
      return;
    if (spectator && binding === k.release) {
      consume(e);
      if (!e.repeat) release(!released);
      return;
    }
    if (released) return;
    if (ctrl) {
      if (!right && !e.repeat && !e.shiftKey && options.shortcut(binding)) consume(e);
      return;
    }
    if (flightActions.some((a) => code && k[a] === code)) {
      held.add(code);
      if (active || right) {
        consume(e);
        moveKeys();
        return;
      }
    }
    if (!right && !released && !e.repeat && !e.shiftKey && options.shortcut(code)) {
      consume(e);
      return;
    }
    if (active || right) consume(e);
  }
  function keyup(e: KeyboardEvent) {
    held.delete(keyCode(e.code));
    keys.delete(keyCode(e.code));
  }
  function begin(e: PointerEvent) {
    if (!e.isPrimary) return;
    claim();
    if (released) {
      consume(e);
      release(false);
      return;
    }
    if (right) {
      consume(e);
      right.moved = true;
      return;
    }
    if (e.button !== 2) return;
    consume(e);
    if (e.buttons !== 2) return;
    options.interrupt();
    canvas.focus({ preventScroll: true });
    if (owner.pointerLockElement !== canvas) canvas.setPointerCapture(e.pointerId);
    right = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      pressed: performance.now(),
      moved: false,
      ctrl: !!(e.ctrlKey || e.metaKey),
      alt: !!e.altKey,
    };
    lookX = e.clientX;
    lookY = e.clientY;
    if (held.size) moveKeys();
    else if (!spectator && options.perspective())
      dwell = setTimeout(() => {
        if (right && !right.ctrl) {
          right.moved = true;
          change(true);
        }
      }, 420);
  }
  function move(e: PointerEvent) {
    if (!e.isPrimary) return;
    const r = right;
    if (r && r.id !== e.pointerId) return;
    if (!r && !aim()) return;
    if (r) {
      consume(e);
      if (!(e.buttons & 2)) {
        releaseRight();
        if (!spectator) change(false);
        return;
      }
      if (e.buttons !== 2) {
        r.moved = true;
        return;
      }
      if (!r.moved && Math.hypot(e.clientX - r.x, e.clientY - r.y) <= 4 && !aim()) return;
      if (!active) change(true);
      if (!aim() || Math.hypot(e.movementX, e.movementY) > 0) r.moved = true;
    }
    if (!active) return;
    const dx = aim() ? e.movementX : e.clientX - lookX;
    const dy = aim() ? e.movementY : e.clientY - lookY;
    lookX = e.clientX;
    lookY = e.clientY;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return;
    const rate = 0.004 * getInputSettings().sensitivity;
    angles.y -= dx * rate;
    angles.x = MathUtils.clamp(angles.x - dy * rate, -limit, limit);
    angles.z = 0;
    camera.quaternion.setFromEuler(angles);
    options.update();
  }
  function end(e: PointerEvent) {
    const r = right;
    if (!r || r.id !== e.pointerId) return;
    consume(e);
    releaseRight();
    if (!spectator) change(false);
    if (
      e.type === 'pointerup' &&
      e.button === 2 &&
      !e.buttons &&
      !r.moved &&
      performance.now() - r.pressed < 420 &&
      Math.hypot(e.clientX - r.x, e.clientY - r.y) <= 4 &&
      r.alt === !!e.altKey &&
      r.ctrl === !!(e.ctrlKey || e.metaKey)
    ) {
      options.tap(e);
    }
  }
  function setSpeed(index: number) {
    if (!Number.isFinite(index)) return;
    speed = MathUtils.clamp(Math.round(index), 0, speeds.length - 1);
    options.onSpeed(speed);
  }
  function wheel(e: WheelEvent) {
    if (!active && !right) {
      // Zoom changes the projection under a screen rectangle. Cancel only
      // live gestures; a completed corner/selection belongs to the editor.
      options.interrupt();
      return;
    }
    consume(e);
    if (right) right.moved = true;
    setSpeed(speed - Math.sign(e.deltaY));
  }
  function blur() {
    held.clear();
    if (released) return;
    stop();
  }
  function hidden() {
    if (owner.hidden) stop();
  }
  function pointerlock() {
    if (owner.pointerLockElement === canvas) {
      if (aim()) locked = true;
      else unlock();
    } else if (locked) stop();
  }
  canvas.addEventListener('pointerdown', begin, capture);
  canvas.addEventListener('pointermove', move, capture);
  canvas.addEventListener('pointerup', end, capture);
  canvas.addEventListener('pointercancel', end, capture);
  canvas.addEventListener('lostpointercapture', end, capture);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault(), capture);
  canvas.addEventListener('wheel', wheel, { ...capture, passive: false });
  canvas.addEventListener('focus', claim, capture);
  canvas.addEventListener('blur', blur, capture);
  function bindOwner() {
    bindings.abort();
    stop();
    options.interrupt();
    owner = canvas.ownerDocument ?? document;
    controlsWindow = owner.defaultView ?? window;
    bindings = new AbortController();
    connect();
    marker();
  }
  function connect() {
    const opts = { capture: true, signal: bindings.signal };
    owner.addEventListener('pointerlockchange', pointerlock, opts);
    owner.addEventListener('visibilitychange', hidden, opts);
    owner.addEventListener('visibilitychange', options.interrupt, opts);
    // A capture listener on window also sees the blur of every text field.
    // Pausing to edit a panel must preserve the click-to-resume guard.
    controlsWindow.addEventListener('blur', blur, { signal: bindings.signal });
    controlsWindow.addEventListener('blur', options.interrupt, { signal: bindings.signal });
    controlsWindow.addEventListener('keydown', keydown, opts);
    controlsWindow.addEventListener('keyup', keyup, opts);
    controlsWindow.addEventListener('resize', marker, opts);
  }
  connect();
  canvas.addEventListener('owf-owner-change', bindOwner, capture);
  const unbind = subscribeInputSettings(() => {
    stop();
    options.interrupt();
  });
  return {
    stop,
    setSpeed,
    setSpectator,
    release,
    marker,
    hint,
    aim,
    temporary: () => !!right,
    dispose() {
      unbind();
      bindings.abort();
      views.delete(canvas);
      stop();
      abort.abort();
    },
  };
}
