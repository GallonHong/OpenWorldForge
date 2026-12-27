import { Detachable } from '../workspace/Detachable';
import { useMemo, useState } from 'react';
import type { EditStatus, XYZ } from '@owf/client';
import { selectionOwner, type GroupAction } from '../../../../packages/client/src/groups';
import type { EditorSelection } from './useEditorSelection';
import './editor-selection.css';

export { groupAt } from '../../../../packages/client/src/groups';
type Props = {
  edit: EditStatus;
  selection: EditorSelection;
  run: (action: GroupAction) => unknown;
  disabled?: boolean;
};

export function GroupPanel({ edit, selection: s, run, disabled }: Props) {
  const [explicit, choose] = useState<{ id: number; frame: typeof s.frame }>();
  const [delta, setDelta] = useState<XYZ>([0, 0, 0]);
  const [rotation, setRotation] = useState<0 | 90 | 180 | 270>(0);
  const matched = useMemo(
    () => selectionOwner(edit.groups, s.selectedCells),
    [edit.groups, s.selectedCells],
  );
  const chosen = explicit && explicit.frame === s.frame ? explicit.id : undefined;
  const group = edit.groups?.find((g) => g.id === (edit.activeGroup ?? chosen ?? matched?.id));
  const n = group?.cells.length ?? s.count;
  const busy = disabled || s.busy;
  const members = useMemo(() => new Set(group?.cells.map((p) => p.join(','))), [group]);
  const owned = s.selectedCells.filter((p) => members.has(p.join(','))).length;
  const assign = (kind: 'add' | 'remove') => {
    if (group)
      void s.dispatchGroup(
        { action: 'group', op: { kind, id: group.id, cells: s.selectedCells } },
        s.selectedCells,
        run,
      );
  };
  function transform(copy: boolean) {
    const motion = { delta, rotation, copy, kind: 'transform' as const };
    void s.dispatchGroup(
      {
        action: 'group',
        op: group ? { ...motion, id: group.id } : { ...motion, cells: s.selectedCells },
      },
      group?.cells ?? s.selectedCells,
      run,
    );
  }
  const ready =
    !!n && (!!group || (s.canGroup && !matched)) && !busy && delta.every(Number.isSafeInteger);
  if (!s.count && !edit.groups?.length) return null;
  const detachableContent = (
    <section className="editor-selection group-actions" aria-label="独立分组">
      <label>
        操作对象
        <select
          value={group?.id ?? 0}
          disabled={!!edit.activeGroup || busy}
          onChange={(e) => choose({ id: Number(e.currentTarget.value), frame: s.frame })}
        >
          <option value={0}>当前选区 · {s.count} 格</option>
          {edit.groups?.map((g) => (
            <option key={g.id} value={g.id}>
              独立组 {g.id} · {g.cells.length} 格
            </option>
          ))}
        </select>
      </label>
      {!group && (
        <button
          type="button"
          disabled={busy || !s.canGroup || !!matched}
          onClick={() =>
            void s.dispatchGroup(
              { action: 'group', op: { kind: 'start', cells: s.selectedCells } },
              s.selectedCells,
              run,
            )
          }
        >
          选区成组并编辑
        </button>
      )}
      {group && (
        <div>
          {edit.activeGroup ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => run({ action: 'group', op: { kind: 'leave' } })}
            >
              退出组编辑
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => run({ action: 'group', op: { kind: 'enter', id: group.id } })}
            >
              进入组编辑
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => s.selectGroup(group.cells)}>
            选中整组
          </button>
        </div>
      )}
      {group && s.count > 0 && (
        <>
          <div>
            <button
              type="button"
              disabled={busy || !s.canAssign || owned > 0}
              onClick={() => assign('add')}
            >
              加入组
            </button>
            <button
              type="button"
              disabled={busy || !s.canAssign || owned !== s.count}
              onClick={() => assign('remove')}
            >
              移出组
            </button>
          </div>
          <small>
            {!s.canAssign
              ? '请用单选或框选明确要调整归属的方块。'
              : owned === s.count
                ? owned === members.size
                  ? '移出全部成员会解散本组，方块仍在原地。'
                  : '只移出选中成员，方块仍在原地。'
                : owned
                  ? '选区中有本组成员，请分别选择组内或组外方块。'
                  : '加入后，选中的方块会随整组移动。'}
          </small>
        </>
      )}
      <small>
        {edit.activeGroup
          ? '组内新增方块会自动归入本组。退出后可单独建造。'
          : group
            ? '选中整组后，可在选区操作中确认入库。'
            : matched
              ? '当前选区已属于独立组，请在操作对象中选中该组。'
              : !s.canGroup
                ? '先完成选区核对，再整体移动或成组。'
                : '首次整体移动或旋转后成组。复制会创建独立的新组。'}
      </small>
      <div>
        {delta.map((v, i) => (
          <label key={i}>
            {'XYZ'[i]}
            <input
              type="number"
              step={1}
              value={Number.isFinite(v) ? v : ''}
              aria-label={'沿 ' + 'XYZ'[i] + ' 移动'}
              onChange={(e) => {
                const next: XYZ = [...delta];
                next[i] = e.currentTarget.valueAsNumber;
                setDelta(next);
              }}
            />
          </label>
        ))}
        <select
          aria-label="旋转角度"
          value={rotation}
          onChange={(e) => setRotation(Number(e.currentTarget.value) as typeof rotation)}
        >
          {[0, 90, 180, 270].map((a) => (
            <option key={a} value={a}>
              {a}°
            </option>
          ))}
        </select>
      </div>
      <div>
        <button
          type="button"
          disabled={!ready || (!rotation && !delta.some(Boolean))}
          onClick={() => transform(false)}
        >
          预览移动或旋转
        </button>
        <button
          type="button"
          disabled={!ready || !delta.some(Boolean)}
          onClick={() => transform(true)}
        >
          预览复制
        </button>
      </div>
    </section>
  );
  return (
    <Detachable id="groups" title="独立分组">
      {detachableContent}
    </Detachable>
  );
}
