// Headless presentation view-model for P1-18 desktop UI so every state is unit-testable offline.
import { ROLE_LABELS } from './presets';
import { PRECEDENCE_LABELS } from './resolver';
import {
  MATERIAL_ROLES,
  type CrossSectionPlanResult,
  type MaterialRole,
  type StyleResolutionResult,
} from './types';

export interface InheritanceRowModel {
  readonly role: MaterialRole;
  readonly roleLabel: string;
  readonly valueText: string;
  readonly sourceLabel: string;
  readonly locked: boolean;
  readonly explicitNone: boolean;
  readonly missingMaterial: boolean;
  readonly trailText: string;
}

export function buildInheritanceRows(
  resolution: StyleResolutionResult,
  filterQuery = '',
): InheritanceRowModel[] {
  const q = filterQuery.trim().toLowerCase();
  const rows: InheritanceRowModel[] = [];
  for (const role of MATERIAL_ROLES) {
    const field = resolution.fields[role];
    const roleLabel = ROLE_LABELS[role];
    const valueText = field.missingMaterial
      ? '材料缺失'
      : field.explicitNone
        ? '无（显式）'
        : (field.value ?? '未指定');
    const sourceLabel = field.source ? PRECEDENCE_LABELS[field.source] : '缺失';
    if (
      q &&
      !roleLabel.toLowerCase().includes(q) &&
      !role.toLowerCase().includes(q) &&
      !valueText.toLowerCase().includes(q) &&
      !sourceLabel.toLowerCase().includes(q)
    ) {
      continue;
    }
    const trailText = field.trail
      .map((t) => `${PRECEDENCE_LABELS[t.source]}:${t.value === 'none' ? '无' : t.value}`)
      .join(' → ');
    rows.push({
      role,
      roleLabel,
      valueText,
      sourceLabel,
      locked: field.locked,
      explicitNone: field.explicitNone,
      missingMaterial: field.missingMaterial,
      trailText,
    });
  }
  return rows;
}

export interface CrossSectionSegment {
  readonly kind: 'left_sidewalk' | 'carriageway' | 'right_sidewalk';
  readonly label: string;
  readonly width: number;
  readonly ratio: number;
}

export function buildCrossSectionSegments(
  tuple: readonly [number, number, number],
): CrossSectionSegment[] {
  const total = Math.max(1, tuple[0] + tuple[1] + tuple[2]);
  return [
    {
      kind: 'left_sidewalk',
      label: `左步道 ${tuple[0]}`,
      width: tuple[0],
      ratio: tuple[0] / total,
    },
    { kind: 'carriageway', label: `车行道 ${tuple[1]}`, width: tuple[1], ratio: tuple[1] / total },
    {
      kind: 'right_sidewalk',
      label: `右步道 ${tuple[2]}`,
      width: tuple[2],
      ratio: tuple[2] / total,
    },
  ];
}

export function summarizeCrossSectionStatus(plan: CrossSectionPlanResult): string {
  if (!plan.ok) {
    const ends = plan.blockedEnds
      .map((b) => `${b.end}(差${b.deficit}${b.suggestedFix ? `，${b.suggestedFix}` : ''})`)
      .join('、');
    const code = plan.errorCode ? ` [${plan.errorCode}]` : '';
    return `已拒绝（零写入）${code} · 受阻端：${ends}`;
  }
  return `可应用 · 外宽 ${plan.outer.join('+')} → 洞内 ${plan.interior.join('+')} · 过渡 ${plan.effectiveRun} 格 · ${plan.deckCells} 格 / ${plan.deckPages} 页`;
}

export function formatApproachSequence(
  plan: CrossSectionPlanResult,
  zone: 'north_approach' | 'south_approach',
): string {
  const widths = plan.slices.filter((s) => s.zone === zone).map((s) => s.carriageway);
  if (zone === 'north_approach') widths.reverse();
  return widths.join('·');
}
