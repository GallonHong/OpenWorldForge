import { Detachable } from './workspace/Detachable';
import { useRef, useState, useMemo, useEffect, type RefObject } from 'react';
import {
  describeMask,
  probeSelection,
  selectionStep,
  type MaskSummary,
  type Selection,
  type SelectionSpec,
  type SelectionGesture,
} from '@owf/client';
import type { createViewport, BlockHit } from '@owf/viewport';
import { SelectionOutlineLegend } from './multi-selection/SelectionOutlineLegend';
import './multi-selection/multi-selection.css';
type Mode = Exclude<SelectionGesture, 'adjust'>;
export type SelectedMask = { spec: SelectionSpec; summary: MaskSummary };
type View = ReturnType<typeof createViewport>;
const modes = { replace: '替换', add: '添加', subtract: '减去' };
function active(spec: SelectionSpec) {
  const { min, max } = spec.ops.find((o) => o.id === spec.activeBoxId)!;
  return { min, max };
}
export function useSelectionTools(
  viewer: RefObject<View | null>,
  token: number | undefined,
  base: Selection | null,
  setRange: (box: Selection | null) => void,
  setHit: (hit: BlockHit | null) => void,
  error: (message: string) => void,
) {
  const [mode, setMode] = useState<Mode>('replace');
  const [only, setOnly] = useState(false);
  const [selected, setSelected] = useState<SelectedMask>();
  const [checking, setChecking] = useState(false);
  const [hint, setHint] = useState('');
  const latest = useRef<SelectionSpec | undefined>(undefined);
  const sequence = useRef(0),
    dragSeq = useRef(0),
    timer = useRef(0);
  function stopDrag() {
    window.clearTimeout(timer.current);
    dragSeq.current++;
    setHint('');
  }
  function show(box: Selection | null, selection?: SelectedMask, hit?: BlockHit) {
    ++sequence.current;
    latest.current = selection?.spec;
    stopDrag();
    setChecking(false);
    setSelected(selection);
    setRange(box);
    if (hit) setHit(hit);
    viewer.current?.setSelection(box, selection?.summary ?? null, hit);
  }
  function clear() {
    show(null);
    setHit(null);
    error('');
    viewer.current?.clearBlock();
  }
  async function measure(spec: SelectionSpec, hit?: BlockHit, refreshToken = token) {
    if (refreshToken === undefined) return;
    const seq = ++sequence.current;
    latest.current = spec;
    setChecking(true);
    try {
      const summary = await probeSelection(refreshToken, spec);
      if (sequence.current !== seq) return;
      show(active(spec), { spec, summary }, hit);
      error('');
    } catch (e) {
      if (sequence.current !== seq) return;
      latest.current = selected?.spec;
      viewer.current?.setSelection(base, selected?.summary ?? null);
      setChecking(false);
      error(String(e));
    }
  }
  function apply(
    box: Selection | null,
    gesture: SelectionGesture = mode,
    hit?: BlockHit,
    nonAir = only,
  ) {
    stopDrag();
    if (!box) {
      show(null);
      return;
    }
    if (!nonAir && (gesture === 'replace' || (gesture === 'adjust' && !latest.current))) {
      show(box, undefined, hit);
      error('');
      return;
    }
    const next = selectionStep(latest.current, base, box, gesture, nonAir);
    if (next.ops.length === 1 && next.ops[0]!.mode === 'replace' && !nonAir) {
      show(active(next), undefined, hit);
      return;
    }
    void measure(next, gesture === 'subtract' ? undefined : hit);
  }
  function drag(box: Selection | null, gesture: SelectionGesture = mode) {
    stopDrag();
    if (!box || token === undefined) return;
    const seq = dragSeq.current;
    const spec = selectionStep(latest.current, base, box, gesture, only);
    const old =
      selected?.summary.totalCells ??
      (base ? base.min.reduce((n, v, i) => n * (base.max[i]! - v + 1), 1) : 0);
    timer.current = window.setTimeout(() => {
      void probeSelection(token, spec)
        .then((summary) => {
          if (seq !== dragSeq.current) return;
          const diff = summary.totalCells - old;
          const change =
            gesture === 'add'
              ? '＋ 将添加 ' + diff
              : gesture === 'subtract'
                ? '－ 将减去 ' + -diff
                : '预选 ' + summary.totalCells;
          setHint('已选 ' + old + ' 格 · ' + change + ' 格');
        })
        .catch((e) => {
          if (seq === dragSeq.current) setHint(String(e));
        });
    }, 42);
  }
  useEffect(
    () => () => {
      ++sequence.current;
      ++dragSeq.current;
      window.clearTimeout(timer.current);
    },
    [],
  );
  function filter(v: boolean) {
    setOnly(v);
    if (base) apply(base, 'adjust', undefined, v);
  }
  function reset() {
    show(null);
    setOnly(false);
    setMode('replace');
  }
  function activate(id: number) {
    if (!selected) return;
    const op = selected.spec.ops.find((o) => o.id === id);
    if (!op) return;
    const spec = { ...selected.spec, activeBoxId: id };
    setOnly(op.nonAirOnly);
    show(active(spec), { spec, summary: { ...selected.summary, activeBoxId: id } });
  }
  const events = useRef({ apply, drag });
  events.current = { apply, drag };
  return {
    mode,
    setMode,
    only,
    filter,
    selected,
    checking,
    hint,
    show,
    apply,
    measure,
    clear,
    reset,
    events,
    base,
    activate,
  };
}
type SelectionTools = ReturnType<typeof useSelectionTools>;
export function SelectionBar({ tools, disabled }: { tools: SelectionTools; disabled: boolean }) {
  const { mode, setMode, only, filter, selected, checking, hint, clear } = tools;
  const summary = selected?.summary;
  const detachableContent = (
    <div className="selection-bar floating" role="group" aria-label="选区布尔模式">
      <div className="ms-modes">
        {(Object.keys(modes) as Mode[]).map((m) => (
          <button
            key={m}
            type="button"
            className="ms-chip"
            aria-pressed={m === mode}
            title={
              {
                replace: '重新框选',
                add: 'Ctrl / Cmd + 单击或拖动',
                subtract: 'Alt / Option + 单击扣一格。拖框扣除请先选「减去」，Alt 拖动旋转视角。',
              }[m]
            }
            disabled={disabled}
            onClick={() => setMode(m)}
          >
            {modes[m]}
          </button>
        ))}
      </div>
      <label>
        <input
          type="checkbox"
          checked={only}
          disabled={disabled || checking}
          onChange={(e) => filter(e.target.checked)}
        />
        仅非空气
      </label>
      <button type="button" className="ms-chip" disabled={disabled} onClick={clear}>
        清空选区
      </button>
      {(hint || summary || checking) && (
        <output aria-label="选区计数">
          {hint ||
            (checking
              ? '计算选区…'
              : summary
                ? '已选 ' + summary.totalCells + ' 格 · 非空气 ' + summary.nonAirCells + ' 格'
                : '')}
        </output>
      )}
    </div>
  );
  return (
    <Detachable id="mask" title="选区布尔模式" width={560} height={260}>
      {detachableContent}
    </Detachable>
  );
}
export function MaskDetails({
  selected,
  activate,
}: {
  selected: SelectedMask;
  activate: (id: number) => void;
}) {
  const { spec, summary } = selected;
  const topology = useMemo(() => describeMask(summary), [summary]);
  return (
    <div className="mask-details">
      <div className="edit-row">
        <label htmlFor="active-selection">活动框</label>
        <select
          id="active-selection"
          value={spec.activeBoxId}
          onChange={(e) => activate(Number(e.target.value))}
        >
          {spec.ops.map((o) => (
            <option key={o.id} value={o.id}>
              #{o.id} {modes[o.mode]} · {o.min.join(', ')} → {o.max.join(', ')}
            </option>
          ))}
        </select>
      </div>
      {summary.conflict && (
        <div className="ms-alert">
          选中保护格（{summary.conflict.join(', ')}），修改该格将拒绝整笔操作。
        </div>
      )}
      <details>
        <summary>
          组合选区 · {summary.pageMasks.length} 页 ·{' '}
          {topology.hasHoles
            ? '含孔洞'
            : topology.isDiscontinuous
              ? '不连续'
              : topology.isFullBox
                ? '完整'
                : '不规则'}
        </summary>
        <SelectionOutlineLegend
          keymap={[
            { input: 'Ctrl / Cmd', label: '添加一格或一框' },
            { input: 'Alt / Option', label: '减去一格或一框' },
            { input: 'Shift', label: '调整活动框' },
            { input: 'Esc', label: '取消拖动或清空选区' },
          ]}
          pageMasks={summary.pageMasks}
          hasHoles={topology.hasHoles}
          isDiscontinuous={topology.isDiscontinuous}
        />
      </details>
      <small>
        坐标只调整活动框。外壳、连线、贴面、变换、阵列、洪水填充和区域保护需要单个完整选框。
      </small>
    </div>
  );
}
