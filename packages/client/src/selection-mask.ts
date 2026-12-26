import { invoke } from '@tauri-apps/api/core';
import { checkConnectedAndHoles, normalizeBox } from './multi-selection/selection';
import type { PageSelectionMask, SelectionOpMode } from './multi-selection/types';
import type { Selection, XYZ, EditAction } from './voxels';
export type SelectionGesture = SelectionOpMode | 'adjust';
export type SelectionSpec = {
  activeBoxId: number;
  ops: (Selection & { id: number; mode: SelectionOpMode; nonAirOnly: boolean })[];
};
export type MaskSummary = {
  activeBoxId: number;
  pageMasks: PageSelectionMask[];
  totalCells: number;
  nonAirCells: number;
  conflict: XYZ | null;
  bounds: [XYZ, XYZ] | null;
};
export function selectionStep(
  previous: SelectionSpec | undefined,
  base: Selection | null,
  box: Selection,
  mode: SelectionGesture,
  nonAirOnly: boolean,
): SelectionSpec {
  const corners = normalizeBox(box.min, box.max);
  const normalized: Selection = { min: [...corners.min], max: [...corners.max] };
  if (mode === 'adjust' && previous)
    return {
      ...previous,
      ops: previous.ops.map((op) =>
        op.id === previous.activeBoxId ? { ...op, ...normalized, nonAirOnly } : op,
      ),
    };
  const step = mode === 'adjust' ? 'replace' : mode;
  const ops: SelectionSpec['ops'] =
    step === 'replace'
      ? []
      : (previous?.ops ?? (base ? [{ ...base, id: 1, mode: 'replace', nonAirOnly: false }] : []));
  const id = Math.max(0, ...ops.map((o) => o.id)) + 1;
  return { activeBoxId: id, ops: [...ops, { ...normalized, id, mode: step, nonAirOnly }] };
}
export function maskAction(action: EditAction, selection: SelectionSpec): EditAction {
  if (action.action === 'preview') {
    if (action.stroke.empty_only || (action.stroke.pattern && action.stroke.pattern !== 'fill'))
      throw Error('请先切换到完整单框');
    return { action: 'masked', stroke: action.stroke, selection };
  }
  if (action.action === 'copy') return { ...action, source: { ...action.source, selection } };
  if (action.action === 'tool') {
    const tool = action.tool;
    if (tool.mode === 'move')
      return { action: 'tool', tool: { ...tool, source: { ...tool.source, selection } } };
    if (tool.mode === 'array' || tool.mode === 'flood') throw Error('阵列和洪水填充需要完整单框');
  }
  if (action.action === 'protect') throw Error('保护区需要完整单框');
  return action;
}
export function maskPoint([px, py, pz]: readonly number[], slot: number): XYZ {
  return [px! * 16 + (slot & 15), py! * 16 + (slot >> 8), pz! * 16 + ((slot >> 4) & 15)];
}
function xyz(p: unknown): p is XYZ {
  return (
    Array.isArray(p) &&
    p.length === 3 &&
    p.every((n) => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647)
  );
}
export function parseMask(data: MaskSummary, active: number): MaskSummary {
  const fail = () => {
    throw Error('选区掩码无效，请重新选择');
  };
  if (
    !data ||
    data.activeBoxId !== active ||
    !Array.isArray(data.pageMasks) ||
    data.pageMasks.length > 65536 ||
    data.totalCells > 65536 ||
    (data.conflict !== null && !xyz(data.conflict))
  )
    fail();
  let total = 0,
    occupied = 0,
    last: readonly number[] | undefined;
  const min: XYZ = [Infinity, Infinity, Infinity],
    max: XYZ = [-Infinity, -Infinity, -Infinity];
  const pageMasks = data.pageMasks.map((p) => {
    if (
      !p ||
      !xyz(p.page) ||
      !Array.isArray(p.slots) ||
      !p.count ||
      p.count !== p.slots.length ||
      p.count > 4096 ||
      !Number.isInteger(p.nonAirCount) ||
      p.nonAirCount < 0 ||
      p.nonAirCount > p.count
    )
      fail();
    if (last) {
      const [a, b, c] = last;
      if ((p.page[0] - a! || p.page[1] - b! || p.page[2] - c!) <= 0) fail();
    }
    last = p.page;
    total += p.count;
    if (total > 65536) fail();
    occupied += p.nonAirCount;
    let prev = -1;
    for (const slot of p.slots) {
      if (!Number.isInteger(slot) || slot <= prev || slot > 4095) fail();
      prev = slot;
      const at = maskPoint(p.page, slot);
      if (!xyz(at)) fail();
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(at[a]!, min[a]!);
        max[a] = Math.max(at[a]!, max[a]!);
      }
    }
    return { ...p, key: p.page.join(',') };
  });
  if (
    total !== data.totalCells ||
    occupied !== data.nonAirCells ||
    JSON.stringify(data.bounds) !== JSON.stringify(total ? [min, max] : null)
  )
    fail();
  return { ...data, pageMasks };
}
export async function probeSelection(
  token: number,
  selection: SelectionSpec,
): Promise<MaskSummary> {
  return parseMask(
    await invoke<MaskSummary>('selection_probe', { token, selection }),
    selection.activeBoxId,
  );
}
export function describeMask(summary: MaskSummary) {
  const cells = new Set<string>();
  for (const p of summary.pageMasks)
    for (const slot of p.slots) cells.add(maskPoint(p.page, slot).join(','));
  const b = summary.bounds;
  return checkConnectedAndHoles(cells, b ? { min: b[0], max: b[1] } : null);
}
