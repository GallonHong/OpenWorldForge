import type { XYZ } from '@owf/client';

// Non-React detail canvases have no editor command host. Keep their fallback
// limited to navigation and copying a coordinate. Never dispatch editing here.
export function viewMenu(canvas: HTMLCanvasElement) {
  let current: AbortController | undefined;
  function close() {
    current?.abort();
    current = undefined;
  }
  function show(x: number, y: number, at: XYZ | null, fly: () => void, focus: () => void) {
    const owner = canvas.ownerDocument ?? document;
    const docWindow = owner.defaultView ?? window;
    if (!owner.createElement) return;
    close();
    current = new AbortController();
    const { signal } = current;
    const menu = owner.createElement('div');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', '视口菜单');
    menu.className = 'viewport-context';
    signal.addEventListener('abort', () => menu.remove());
    const items: HTMLButtonElement[] = [];
    function add(text: string, run: () => void) {
      const button = owner.createElement('button');
      button.textContent = text;
      button.type = 'button';
      button.setAttribute('role', 'menuitem');
      button.onclick = () => {
        close();
        canvas.focus({ preventScroll: true });
        run();
      };
      menu.append(button);
      items.push(button);
    }
    if (at) {
      const label = owner.createElement('small');
      label.textContent = at.join(', ');
      menu.append(label);
      add('聚焦此处', focus);
      if (navigator.clipboard?.writeText)
        add(
          '复制坐标',
          () =>
            void navigator.clipboard.writeText(at.join(', ')).catch(() => {
              // Keep the coordinates selectable if the host declined clipboard access.
              show(x, y, at, fly, focus);
            }),
        );
    }
    add('进入旁观', fly);
    (canvas.closest('dialog') ?? owner.body).append(menu);
    menu.style.left = Math.max(4, Math.min(x, docWindow.innerWidth - menu.offsetWidth - 4)) + 'px';
    menu.style.top = Math.max(4, Math.min(y, docWindow.innerHeight - menu.offsetHeight - 4)) + 'px';
    menu.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape' || e.key === 'Tab') {
        e.preventDefault();
        close();
        canvas.focus();
        return;
      }
      if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        items.at(e.key === 'Home' ? 0 : -1)?.focus();
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const i = items.findIndex((b) => b === owner.activeElement);
      items[(i + items.length + (e.key === 'ArrowUp' ? -1 : 1)) % items.length]?.focus();
    });
    items[0]?.focus();
    owner.addEventListener(
      'pointerdown',
      (event) => {
        if (menu.contains(event.target as Node)) return;
        if ((event.target as Element).closest?.('canvas')) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        close();
      },
      { capture: true, signal },
    );
    docWindow.addEventListener('blur', close, { signal });
    canvas.addEventListener('owf-owner-change', close, { signal });
  }
  return { show, close };
}
