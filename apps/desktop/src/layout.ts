export type PanelId = 'outliner' | 'inspector';
export type Side = 'left' | 'right';
export type Layout = {
  dock: Side | 'split';
  first: PanelId; // Top when stacked, left when split.
  left: number;
  right: number;
  ratio: number;
};

export const defaultLayout: Layout = {
  dock: 'right',
  first: 'outliner',
  left: 0,
  right: 0,
  ratio: 0.5,
};
export const storageKey = 'owf.workspace.v1';
export const other = (id: PanelId) => (id === 'outliner' ? 'inspector' : 'outliner');
export const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(value, max));

export function readLayout(): Layout {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (
      data &&
      ['left', 'right', 'split'].includes(data.dock) &&
      ['outliner', 'inspector'].includes(data.first) &&
      [data.left, data.right].every((n) => Number.isInteger(n) && n >= 0 && n <= 560) &&
      Number.isFinite(data.ratio) &&
      data.ratio > 0 &&
      data.ratio < 1
    ) {
      const { dock, first, left, right, ratio } = data;
      return { dock, first, left, right, ratio };
    }
  } catch {
    // The host may block storage, or an interrupted write may be unreadable.
  }
  return defaultLayout;
}

const gap = 6;
const minWidth = 276;
const minView = 420;
// Fit saved preferences to the current window without rewriting them on resize.
export function fitLayout(layout: Layout, width: number, height: number) {
  const compact = width <= 734;
  const canSplit = width >= minView + 2 * (minWidth + gap);
  const dock = !canSplit && layout.dock === 'split' ? 'right' : layout.dock;
  const auto = width < 945 ? 277 : Math.round(clamp(width * 0.24, 302, 380));
  const budget = width - minView - (dock === 'split' ? 2 : 1) * gap;
  const sideWidth = (value: number) =>
    compact ? Math.min(width, 280) : clamp(value || auto, minWidth, Math.min(560, budget));
  let left = dock === 'right' ? 0 : sideWidth(layout.left);
  let right = dock === 'left' ? 0 : sideWidth(layout.right);
  if (dock === 'split' && left + right > budget) {
    left = clamp(Math.round((budget * left) / (left + right)), minWidth, budget - minWidth);
    right = budget - left;
  }
  const space = Math.max(2, height - gap);
  const minHeight = Math.min(156, Math.floor(space / 2));
  const top = clamp(Math.round(space * layout.ratio), minHeight, space - minHeight);
  return {
    dock,
    compact,
    canSplit,
    left,
    right,
    gap,
    top,
    space,
    minHeight,
    minWidth,
    maxLeft: Math.min(560, budget - right),
    maxRight: Math.min(560, budget - left),
  };
}

export function place(
  layout: Layout,
  fit: ReturnType<typeof fitLayout>,
  id: PanelId,
  side: Side,
  above: boolean,
): Layout {
  const occupied =
    fit.dock === 'split' ? (side === 'left') !== (layout.first === id) : side === fit.dock;
  if (!occupied && fit.canSplit) {
    return { ...layout, dock: 'split', first: side === 'left' ? id : other(id) };
  }
  return { ...layout, dock: side, first: above ? id : other(id) };
}
