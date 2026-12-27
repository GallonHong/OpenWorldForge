import { useLayoutEffect, useMemo, useRef, useState, useImperativeHandle, type Ref } from 'react';
import type { EditStatus, XYZ } from '@owf/client';
import type { createViewport } from '@owf/viewport';
import {
  groupBounds,
  selectionOwner,
  type GroupAction,
} from '../../../../packages/client/src/groups';
import { adjacentBlock } from '../EditPanel';
import type { EditorSelection } from '../extraction/useEditorSelection';

export type MotionCommands = { start: (mode: Phase) => void; eligible: boolean };
type Target = {
  commands?: Ref<MotionCommands>;
  canvas: HTMLCanvasElement | null;
  viewer: ReturnType<typeof createViewport> | null;
  data: EditStatus;
  selection: EditorSelection;
  blocked: boolean;
  run: (action: GroupAction) => unknown;
};
type Phase = 'move' | 'copy';
const zero: XYZ = [0, 0, 0];
const diff = (a: XYZ, b: XYZ): XYZ => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

// Only a display transform is updated during the drag. Reuse the same
// cross-window read, Rust ownership and collision checks as numeric placement.
export function GroupMotion({
  canvas,
  viewer,
  data,
  selection: s,
  blocked,
  run,
  commands,
}: Target) {
  const [phase, setPhase] = useState<Phase>();
  const [tip, describe] = useState('');
  const latest = useRef({ s, run });
  latest.current = { s, run };
  const positions = s.selectedCells;
  const group = useMemo(() => selectionOwner(data.groups, positions), [data.groups, positions]);
  const eligible = !!positions.length && !s.busy && !blocked && (!!group || s.canGroup);
  useImperativeHandle(
    commands,
    () => ({
      eligible,
      start: (mode) => {
        if (eligible) setPhase(mode);
      },
    }),
    [eligible],
  );
  function submit(delta: XYZ, copy: boolean, rotation: 0 | 90) {
    const current = latest.current;
    const op = { kind: 'transform' as const, delta, rotation, copy };
    const cells = group?.cells ?? current.s.selectedCells;
    void current.s.dispatchGroup(
      { action: 'group', op: group ? { ...op, id: group.id } : { ...op, cells } },
      cells,
      current.run,
    );
  }
  useLayoutEffect(() => {
    if (!phase) return;
    if (!viewer || !canvas || !eligible) {
      setPhase(undefined);
      return;
    }
    const win = canvas.ownerDocument.defaultView!;
    const lifetime = new AbortController();
    const opts = { capture: true, signal: lifetime.signal };
    const [min, max] = groupBounds(
      { action: 'group', op: { kind: 'start', cells: positions } },
      positions,
    );
    const base: XYZ = [
      Math.floor((min[0] + max[0]) / 2),
      min[1],
      Math.floor((min[2] + max[2]) / 2),
    ];
    const member = new Set(positions.map((p) => p.join(',')));
    let pointer: number | undefined;
    let origin: XYZ | undefined;
    let delta: XYZ | undefined;
    let current: [number, number] | undefined;
    let frame: number | undefined;
    function cancel() {
      if (pointer !== undefined && canvas!.hasPointerCapture(pointer))
        canvas!.releasePointerCapture(pointer);
      pointer = undefined;
      origin = undefined;
      setPhase(undefined);
    }
    function target(x: number, y: number) {
      const r = canvas!.getBoundingClientRect();
      if (x < r.left || x >= r.right || y < r.top || y >= r.bottom) return;
      if (origin) {
        const at = viewer!.pointOnLevel(x, y, origin[1]);
        return at ? diff(at, origin) : undefined;
      }
      const hit = viewer!.pickBlockAt(x, y);
      const landing = hit ? adjacentBlock(hit) : viewer!.pickWorkplaneAt(x, y);
      return landing ? diff(landing, base) : undefined;
    }
    function display(x: number, y: number) {
      const next = target(x, y);
      if (next?.join() === delta?.join()) return;
      delta = next;
      viewer!.groupGhost(null, next ?? zero);
      describe(next ? 'ΔX ' + next[0] + ' · Y ' + next[1] + ' · Z ' + next[2] : '请指向可用的地面');
    }
    function coords(e: PointerEvent): [number, number] {
      if (canvas!.dataset.spectator !== 'active') return [e.clientX, e.clientY];
      const r = canvas!.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    }
    const consume = (e: PointerEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const hint = '拖动选区平移，或点地面指定落点';
    describe(hint);
    viewer.groupGhost(positions, zero);
    win.addEventListener(
      'pointerdown',
      (e) => {
        if (e.target !== canvas || e.altKey || !e.isPrimary || e.button !== 0 || e.buttons !== 1)
          return;
        consume(e);
        pointer = e.pointerId;
        current = coords(e);
        const hit = viewer.pickBlockAt(...current);
        if (hit && member.has(hit.at.join(','))) {
          origin = viewer.pointOnLevel(...current, hit.at[1]) ?? hit.at;
        } else origin = undefined;
        if (canvas.ownerDocument.pointerLockElement !== canvas)
          canvas.setPointerCapture(e.pointerId);
        canvas.focus({ preventScroll: true });
        display(...current);
      },
      opts,
    );
    win.addEventListener(
      'pointermove',
      (e) => {
        if (
          !e.isPrimary ||
          e.target !== canvas ||
          e.altKey ||
          (e.buttons !== 0 && pointer === undefined)
        )
          return;
        if (pointer !== undefined) {
          if (e.pointerId !== pointer) return;
          if (e.buttons !== 1) {
            cancel();
            return;
          }
          consume(e);
        } else if (canvas.dataset.spectator === 'active') return;
        current = coords(e);
        frame ??= win.requestAnimationFrame(() => {
          frame = undefined;
          if (current) display(...current);
        });
      },
      opts,
    );
    win.addEventListener(
      'pointerup',
      (e) => {
        if (pointer !== e.pointerId || e.button !== 0) return;
        consume(e);
        const next = target(...coords(e));
        pointer = undefined;
        origin = undefined;
        if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
        if (!next || !next.some(Boolean)) {
          viewer.groupGhost(null, zero);
          delta = undefined;
          current = undefined;
          describe(next ? '仍在原位，请拖到其他位置' : '请把选区放在视口内的已知位置');
          return;
        }
        setPhase(undefined);
        submit(next, phase === 'copy', 0);
      },
      opts,
    );
    win.addEventListener(
      'keydown',
      (e) => {
        if (
          e.isComposing ||
          e.defaultPrevented ||
          e.code !== 'Escape' ||
          canvas.ownerDocument.querySelector('dialog:modal,[role=menu]')
        )
          return;
        e.preventDefault();
        e.stopImmediatePropagation();
        cancel();
      },
      opts,
    );
    win.addEventListener(
      'pointercancel',
      (e) => {
        if (pointer === e.pointerId) cancel();
      },
      opts,
    );
    win.addEventListener('blur', cancel, opts);
    return () => {
      lifetime.abort();
      if (frame !== undefined) win.cancelAnimationFrame(frame);
      if (pointer !== undefined && canvas.hasPointerCapture(pointer))
        canvas.releasePointerCapture(pointer);
      viewer.groupGhost([], zero);
    };
  }, [phase, viewer, canvas, eligible, group?.id, data.token, s.frame]);
  if (!eligible) return null;
  return phase ? (
    <>
      <span role="status">
        {phase === 'copy' ? '复制' : '移动'} · {tip}
      </span>
      <button type="button" onClick={() => setPhase(undefined)}>
        取消定位
      </button>
    </>
  ) : (
    <>
      <button type="button" onClick={() => setPhase('move')}>
        移动选区
      </button>
      <button type="button" onClick={() => submit(zero, false, 90)}>
        旋转 90°
      </button>
      <button type="button" onClick={() => setPhase('copy')}>
        复制到…
      </button>
    </>
  );
}
