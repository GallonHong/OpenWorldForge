import { useEffect, useState, type FormEvent } from 'react';
import { BoxSelect, RotateCcw, Save, X } from 'lucide-react';
import { Foldout, Property, ToolButton } from '@owf/ui';
import { type XYZ } from '@owf/client';
import {
  PART_ROLE_LABELS,
  type AnnotatePartInput,
  type PartRole,
  type SmartPartAnnotation,
} from '../../../../packages/client/src/asset-editor';

export interface BoxAnnotationFormProps {
  selectedPart?: SmartPartAnnotation;
  existingParts: readonly SmartPartAnnotation[];
  onSave: (input: AnnotatePartInput) => void;
  onCancel?: () => void;
}

const ROLE_OPTIONS: PartRole[] = [
  'road',
  'roof',
  'lamp',
  'protected',
  'tower',
  'pier',
  'walkway',
  'other',
];

function formStateFromPart(part?: SmartPartAnnotation) {
  return {
    id: part?.id ?? 'custom-part-01',
    name: part?.name ?? '新标注构件',
    role: part?.role ?? ('road' as PartRole),
    min: part ? ([part.min.x, part.min.y, part.min.z] as XYZ) : ([0, 8, 0] as XYZ),
    max: part ? ([part.max.x, part.max.y, part.max.z] as XYZ) : ([10, 8, 16] as XYZ),
    mutable: part?.mutable ?? true,
    protectedVolume: Boolean(part?.protectedVolume || part?.role === 'protected'),
    note: part?.note ?? '',
  };
}

/**
 * Manual box-selection annotation form (`框选标注`).
 * Supports Chinese IME input, road/roof/lamp/protected volume roles, Save, Cancel, and Reset.
 */
export function BoxAnnotationForm({
  selectedPart,
  existingParts,
  onSave,
  onCancel,
}: BoxAnnotationFormProps) {
  const [draft, setDraft] = useState(() => formStateFromPart(selectedPart));
  const [error, setError] = useState('');

  useEffect(() => {
    setDraft(formStateFromPart(selectedPart));
    setError('');
  }, [selectedPart]);

  function updateCoord(bound: 'min' | 'max', axis: 0 | 1 | 2, rawValue: string) {
    const num = Number(rawValue);
    if (!Number.isInteger(num)) return;
    setDraft((prev) => {
      const next = [...prev[bound]] as XYZ;
      next[axis] = num;
      return { ...prev, [bound]: next };
    });
  }

  function handleReset() {
    setDraft(formStateFromPart(selectedPart));
    setError('');
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    try {
      onSave({
        id: draft.id,
        name: draft.name,
        role: draft.role,
        min: draft.min,
        max: draft.max,
        parent: selectedPart?.parent ?? existingParts.find((p) => p.id === 'bridge-root')?.id,
        mutable: draft.protectedVolume ? false : draft.mutable,
        protectedVolume: draft.protectedVolume,
        note: draft.note || undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Foldout label="框选标注（道路 / 屋顶 / 路灯 / 保留体积）" initial>
      <form
        className="ae-form"
        onSubmit={handleSubmit}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape' && onCancel) {
            e.stopPropagation();
            onCancel();
          }
        }}
        aria-label="框选构件标注"
      >
        <Property label="构件 ID">
          <input
            type="text"
            className="ae-input"
            aria-label="构件稳定标识"
            value={draft.id}
            onChange={(e) => setDraft((d) => ({ ...d, id: e.target.value }))}
          />
        </Property>
        <Property label="构件名称">
          <input
            type="text"
            className="ae-input"
            aria-label="构件中文名称"
            placeholder="支持中文输入，例如：北侧煤气灯"
            value={draft.name}
            onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
          />
        </Property>
        <Property label="构件类型">
          <select
            className="ae-input"
            aria-label="构件类型"
            value={draft.role}
            onChange={(e) => {
              const role = e.target.value as PartRole;
              const isProt = role === 'protected';
              setDraft((d) => ({
                ...d,
                role,
                protectedVolume: isProt ? true : d.protectedVolume,
                mutable: isProt ? false : d.mutable,
              }));
            }}
          >
            {ROLE_OPTIONS.map((role) => (
              <option key={role} value={role}>
                {PART_ROLE_LABELS[role]} ({role})
              </option>
            ))}
          </select>
        </Property>

        <div className="ae-coords-block">
          <div className="ae-coords-row">
            <span className="ae-coords-label">最小角</span>
            {(['X', 'Y', 'Z'] as const).map((axis, idx) => (
              <label key={axis} className={`ae-axis axis-${axis.toLowerCase()}`}>
                <b>{axis}</b>
                <input
                  type="number"
                  aria-label={`最小角${axis}`}
                  value={draft.min[idx]}
                  onChange={(e) => updateCoord('min', idx as 0 | 1 | 2, e.target.value)}
                />
              </label>
            ))}
          </div>
          <div className="ae-coords-row">
            <span className="ae-coords-label">最大角</span>
            {(['X', 'Y', 'Z'] as const).map((axis, idx) => (
              <label key={axis} className={`ae-axis axis-${axis.toLowerCase()}`}>
                <b>{axis}</b>
                <input
                  type="number"
                  aria-label={`最大角${axis}`}
                  value={draft.max[idx]}
                  onChange={(e) => updateCoord('max', idx as 0 | 1 | 2, e.target.value)}
                />
              </label>
            ))}
          </div>
        </div>

        <Property label="改写权限">
          <label className="ae-check">
            <input
              type="checkbox"
              aria-label="标记为保留体积（禁止覆写）"
              checked={draft.protectedVolume}
              onChange={(e) =>
                setDraft((d) => ({
                  ...d,
                  protectedVolume: e.target.checked,
                  mutable: e.target.checked ? false : d.mutable,
                }))
              }
            />
            保留体积（禁止覆盖）
          </label>
        </Property>

        <Property label="标注备注">
          <input
            type="text"
            className="ae-input"
            aria-label="标注备注"
            value={draft.note}
            onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
          />
        </Property>

        {error && (
          <div className="ae-error" role="alert">
            {error}
          </div>
        )}

        <div className="ae-btn-row">
          <button type="submit" className="ae-primary-btn">
            <Save size={14} />
            保存标注
          </button>
          <ToolButton icon={RotateCcw} label="重置" onClick={handleReset} />
          {onCancel && <ToolButton icon={X} label="取消" onClick={onCancel} />}
          <span className="ae-hint-inline">
            <BoxSelect size={12} /> 含两端点整数格
          </span>
        </div>
      </form>
    </Foldout>
  );
}
