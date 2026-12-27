import type { EditStatus, XYZ } from './voxels';

export type EditGroup = { id: number; cells: XYZ[] };
export type GroupAction = {
  action: 'group';
  scope?: [number, number, number];
  op:
    | { kind: 'enter'; id: number }
    | { kind: 'start'; cells: XYZ[] }
    | { kind: 'add' | 'remove'; id: number; cells: XYZ[] }
    | { kind: 'leave' }
    | ({ kind: 'transform'; delta: XYZ; copy: boolean; rotation: 0 | 90 | 180 | 270 } & (
        { id: number; cells?: never } | { cells: XYZ[]; id?: never }
      ));
};

export function validGroups(groups: unknown, active?: number) {
  if (groups === undefined) return active === undefined;
  if (!Array.isArray(groups) || groups.length > 256) return false;
  const seen = new Set<string>(),
    ids = new Set<number>();
  for (const g of groups) {
    if (
      !g ||
      !Number.isInteger(g.id) ||
      g.id <= 0 ||
      // Ordinary groups use the step number. Each generated street may
      // additionally own up to four independently editable shop groups.
      g.id > 256 + 4 * 256 ||
      ids.has(g.id) ||
      !Array.isArray(g.cells) ||
      !g.cells.length ||
      g.cells.length > 65536
    )
      return false;
    ids.add(g.id);
    for (const p of g.cells) {
      if (
        !Array.isArray(p) ||
        p.length !== 3 ||
        !p.every((n) => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647)
      )
        return false;
      const k = p.join(',');
      if (seen.has(k)) return false;
      seen.add(k);
    }
  }
  return active === undefined || ids.has(active);
}
export function groupAt(edit: Pick<EditStatus, 'groups'> | undefined, at: XYZ) {
  return edit?.groups?.find((g) =>
    g.cells.some((p) => p[0] === at[0] && p[1] === at[1] && p[2] === at[2]),
  );
}

// Whole-object commands need exact membership, never a matching bounding
// box. A street lamp inside the box does not become part of the shop.
export function selectionOwner(groups: readonly EditGroup[] | undefined, cells: readonly XYZ[]) {
  if (!groups?.length || !cells.length) return undefined;
  const positions = new Set(cells.map((p) => p.join(',')));
  if (positions.size !== cells.length) return undefined;
  return groups.find(
    (g) => g.cells.length === cells.length && g.cells.every((p) => positions.has(p.join(','))),
  );
}

export function groupBounds(action: GroupAction, cells: readonly XYZ[]): [XYZ, XYZ] {
  if (!cells.length) throw Error('请先选择分组成员');
  const min: XYZ = [...cells[0]!],
    max: XYZ = [...cells[0]!];
  for (const p of cells)
    for (const i of [0, 1, 2] as const) {
      min[i] = Math.min(min[i], p[i]);
      max[i] = Math.max(max[i], p[i]);
    }
  const op = action.op;
  if (op.kind === 'transform') {
    const swap = op.rotation === 90 || op.rotation === 270;
    const low = [...min],
      high = [...max];
    for (const i of [0, 1, 2] as const) {
      const j = swap ? 2 - i : i,
        at = low[i]! + op.delta[i];
      min[i] = Math.min(min[i], at);
      max[i] = Math.max(max[i], at + high[j]! - low[j]!);
    }
  }
  return [min, max];
}

// A hand selection should stay on the exact edited subset while membership
// changes. A failed command followed by an unrelated edit is not a match.
export function changedMembership(
  before: EditGroup[] | undefined,
  after: EditGroup[] | undefined,
  id: number,
  cells: readonly XYZ[],
) {
  const positions = (groups: EditGroup[] | undefined) =>
    new Set(groups?.find((g) => g.id === id)?.cells.map((p) => p.join(',')));
  const a = positions(before),
    b = positions(after);
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  return (
    !!cells.length &&
    large.size - small.size === cells.length &&
    cells.every((p) => !small.has(p.join(',')) && large.has(p.join(','))) &&
    Array.from(small).every((p) => large.has(p))
  );
}
