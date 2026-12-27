import {
  fitNativePanel,
  nativePanels as isTauri,
  type Bounds,
} from '../../../../packages/client/src/panel-windows';
type Preference = { floating: boolean; bounds?: Bounds };
const prefix = 'owf.panel.v1.';
export function readPanel(id: string): Preference {
  try {
    const data = JSON.parse(localStorage.getItem(prefix + id) ?? 'null');
    const b = data?.bounds as Bounds | undefined;
    const valid =
      b &&
      [b.x, b.y, b.width, b.height].every(
        (n) => Number.isSafeInteger(n) && Math.abs(n) < 1_000_000,
      ) &&
      b.width >= 320 &&
      b.width <= 8192 &&
      b.height >= 240 &&
      b.height <= 8192;
    return { floating: data?.floating === true, bounds: valid ? b : undefined };
  } catch {
    return { floating: false };
  }
}
function persist(id: string, p: Preference) {
  try {
    localStorage.setItem(prefix + id, JSON.stringify(p));
  } catch {
    /* Keep the live layout available when storage is disabled. */
  }
}
export function clearPositions() {
  document
    .querySelectorAll('.dock-root>.editor-detail')
    .forEach((el) => el.dispatchEvent(new Event('owf-reset')));
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(prefix)) localStorage.removeItem(k);
  } catch {
    /* Window recovery remains available. */
  }
}

type Frame = { dock: () => void; focus: () => void; title: string };
let floating = new Map<string, Frame>();
const subscribers = new Set<() => void>();
function publish() {
  floating = new Map(floating);
  for (const l of subscribers) l();
}
export const panelStore = {
  read: () => floating,
  listen: (l: () => void) => {
    subscribers.add(l);
    return () => {
      subscribers.delete(l);
    };
  },
  recover: () => {
    for (const f of [...floating.values()]) f.dock();
  },
};

function transfer(host: HTMLElement, destination: HTMLElement) {
  const modals = [...host.querySelectorAll<HTMLDialogElement>('dialog[open]')];
  for (const d of modals) d.close();
  destination.appendChild(host);
  for (const d of modals) d.showModal();
  for (const c of host.querySelectorAll('canvas')) c.dispatchEvent(new Event('owf-owner-change'));
}

export interface FrameOptions {
  id: string;
  title: string;
  width?: number;
  height?: number;
}
export function floatPanel(
  opts: FrameOptions,
  host: HTMLDivElement,
  slot: HTMLDivElement,
  notify: (error?: string) => void,
) {
  const { id, title, width = 500, height = 690 } = opts;
  const saved = readPanel(id);
  let bounds = saved.bounds;
  const request = isTauri() ? undefined : bounds;
  const w = request?.width ?? width,
    h = request?.height ?? height;
  const prefs = ['popup=yes', 'width=' + w, 'height=' + h];
  if (request) prefs.push('left=' + request.x, 'top=' + request.y);
  const child = window.open('about:blank', '_blank', prefs.join(','));
  if (!child) throw Error('窗口未能打开。请允许本地弹窗后重试。');
  let alive = true,
    timer: number | undefined;
  const source = host.ownerDocument;
  const abort = new AbortController();
  const syncStyles = () => {
    if (child.closed) return;
    const head = child.document.head;
    const fragment = child.document.createDocumentFragment();
    for (const css of document.querySelectorAll<HTMLLinkElement | HTMLStyleElement>(
      'link[rel=stylesheet],style',
    )) {
      const node = css.cloneNode(true) as HTMLLinkElement | HTMLStyleElement;
      if (css.tagName === 'LINK') (node as HTMLLinkElement).href = (css as HTMLLinkElement).href;
      node.dataset.owfStyle = '';
      fragment.appendChild(node);
    }
    head.querySelectorAll('[data-owf-style]').forEach((el) => el.remove());
    head.appendChild(fragment);
  };
  let styles: MutationObserver | undefined;
  function finish(remember: boolean, restore: boolean, closing = false) {
    if (!alive) return;
    alive = false;
    clearInterval(timer);
    abort.abort();
    styles?.disconnect();
    if (slot.isConnected) transfer(host, slot);
    floating.delete(id);
    publish();
    persist(id, { floating: remember, bounds });
    if (!closing && !child!.closed) child!.close();
    if (restore) notify();
  }
  const dock = () => finish(false, true);
  try {
    if (child.location.href !== 'about:blank' || child.opener !== window)
      throw Error('子窗口未能建立本地连接。');
    const doc = child.document;
    doc.documentElement.lang = document.documentElement.lang;
    doc.documentElement.className = document.documentElement.className;
    doc.title = title + ' · OpenWorldForge';
    doc.body.className = 'owf-detached';
    doc.body.dataset.panel = id;
    syncStyles();
    styles = new MutationObserver(syncStyles);
    styles.observe(document.head, { childList: true });
    transfer(host, doc.body);
    const signal = abort.signal;
    child.addEventListener('pagehide', () => finish(false, true, true), { signal, once: true });
    window.addEventListener('pagehide', () => finish(true, false), { signal, once: true });
    child.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.code === 'KeyR')) {
          e.preventDefault();
          dock();
        }
      },
      { signal, capture: true },
    );
    // Only forward the project history keys if neither the focused control
    // nor the workbench handled them. No general key or IPC forwarding.
    if (!id.startsWith('studio-') && !id.startsWith('graph-') && id !== 'facade') {
      child.addEventListener(
        'keydown',
        (e) => {
          if (
            e.defaultPrevented ||
            e.isComposing ||
            e.repeat ||
            e.altKey ||
            (!e.ctrlKey && !e.metaKey) ||
            !['KeyZ', 'KeyY'].includes(e.code) ||
            (e.shiftKey && e.code === 'KeyY')
          )
            return;
          const target = e.target as Element | null;
          if (
            target?.closest?.(
              'input,textarea,select,[contenteditable=true],dialog,[role=menu],[data-local-history]',
            )
          )
            return;
          const key = new KeyboardEvent('keydown', {
            cancelable: true,
            bubbles: true,
            key: e.key,
            code: e.code,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            shiftKey: e.shiftKey,
          });
          if (!window.dispatchEvent(key)) e.preventDefault();
        },
        { signal },
      );
    }
    child.addEventListener('dragover', (e) => e.preventDefault(), { signal });
    child.addEventListener('drop', (e) => e.preventDefault(), { signal });
    const frame = { title, dock, focus: () => child.focus() };
    floating.set(id, frame);
    publish();
    let running = false,
      first = true;
    async function check() {
      if (!alive || !child) return;
      if (child.closed) {
        dock();
        return;
      }
      if (running) return;
      running = true;
      try {
        let next: Bounds;
        if (isTauri()) {
          const label = (
            child as Window & {
              __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } };
            }
          ).__TAURI_INTERNALS__?.metadata?.currentWindow?.label;
          if (!label || !/^main-created-\d+$/.test(label)) return;
          next = await fitNativePanel(label, first ? (bounds ?? null) : null);
        } else
          next = {
            x: child.screenX,
            y: child.screenY,
            width: child.innerWidth,
            height: child.innerHeight,
          };
        if (!alive) return;
        if (first || JSON.stringify(bounds) !== JSON.stringify(next)) {
          bounds = next;
          persist(id, { floating: true, bounds });
        }
        first = false;
      } catch (e) {
        if (String(e).includes('已关闭')) dock();
      } finally {
        running = false;
      }
    }
    timer = window.setInterval(() => void check(), 1200);
    void check();
    return () => finish(true, false);
  } catch (e) {
    if (host.ownerDocument !== source) transfer(host, slot);
    finish(false, false);
    throw e;
  }
}
