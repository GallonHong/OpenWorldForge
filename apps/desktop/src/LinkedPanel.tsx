import { useState } from 'react';
import { Move3D, BoxSelect, Link2Off, ArrowUpCircle, Plus } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import type {
  EditAction,
  InstanceOp,
  LinkedSource,
  LinkedInfo,
  LinkedPart,
  Selection,
  XYZ,
} from '@owf/client';
import { PART_ROLE_LABELS } from '../../../packages/client/src/asset-editor/annotations';
import { PartTreePanel } from './asset-editor/PartTreePanel';
import './asset-editor/asset-editor.css';
import './linked.css';

const point = ([x, y, z]: XYZ) => ({ x, y, z });
export function LinkedPanel({
  instances,
  master,
  box,
  disabled,
  selectBox,
  run,
}: {
  instances: LinkedInfo[];
  master: LinkedSource | undefined;
  box: Selection | null;
  disabled: boolean;
  selectBox: (b: Selection) => void;
  run: (a: EditAction) => void;
}) {
  const [selected, pick] = useState<number>();
  const [keep, setKeep] = useState(false);
  const [partId, selectPart] = useState('');
  const [name, rename] = useState('');
  const [role, setRole] = useState<LinkedPart['role']>('roof');
  const item = instances.find((i) => i.id === selected) ?? instances[instances.length - 1]!;
  const { id, parts, version } = item;
  const send = (op: InstanceOp) => run({ action: 'instance', op });
  const focus = ([min, max]: [XYZ, XYZ]) => selectBox({ min, max });
  const next =
    master?.library_id === item.library_id && master.version > version ? master : undefined;
  return (
    <fieldset className="linked-instances" aria-label="关联实例" disabled={disabled}>
      <legend>关联实例 · {instances.length}</legend>
      <div className="edit-row">
        <select
          aria-label="选择关联实例"
          value={id}
          onChange={(e) => {
            pick(Number(e.target.value));
            setKeep(false);
            selectPart('');
          }}
        >
          {instances.map((i) => (
            <option key={i.id} value={i.id}>
              #{i.id} {i.name} · v{i.version}
            </option>
          ))}
        </select>
        <ToolButton
          compact
          icon={BoxSelect}
          label="选中实例范围"
          onClick={() => focus(item.bounds)}
        />
        <ToolButton
          compact
          icon={Link2Off}
          label="解除关联"
          title="保留当前方块，可撤销"
          onClick={() => send({ kind: 'detach', id })}
        />
      </div>
      <small>
        目标 {item.target.join(', ')} · {item.orientation.rotation}° ·{' '}
        {item.parts.filter((p) => p.locked).length} 已锁定
      </small>
      <details>
        <summary>移动关联实例</summary>
        <small>点选空地或填写选区，最小角作为新目标。移动母版与构件，默认遇手改停止。</small>
        <label>
          <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
          手改留在原位，新址用母版
        </label>
        <ToolButton
          label="预览移动实例"
          icon={Move3D}
          disabled={!box}
          onClick={() =>
            box && send({ kind: 'move', id, previous: version, target: box.min, keep_manual: keep })
          }
        />
      </details>
      {next ? (
        <ToolButton
          icon={ArrowUpCircle}
          label={'预览升级至 v' + next.version}
          onClick={() =>
            send({
              kind: 'upgrade',
              id,
              previous: version,
              library_id: next.library_id,
              version: next.version,
              asset_id: next.asset_id,
              asset_version: next.asset_version,
            })
          }
        />
      ) : (
        <small>在素材库载入同一母版的新版本即可升级。</small>
      )}
      {parts.length > 0 && (
        <PartTreePanel
          key={id}
          selectedPartId={partId}
          parts={parts.map((p) => ({
            id: p.id,
            name: p.name,
            role: p.role,
            min: point(p.bounds[0]),
            max: point(p.bounds[1]),
            manual: true,
            confirmed: true,
            confidence: 'manual',
            mutable: p.role !== 'protected',
            protectedVolume: p.role === 'protected',
          }))}
          locks={Object.fromEntries(parts.map((p) => [p.id, { locked: p.locked }]))}
          onSelectPart={(key) => {
            selectPart(key);
            focus(parts.find((p) => p.id === key)!.bounds);
          }}
          onToggleLock={(key) => {
            const p = parts.find((p) => p.id === key)!;
            send({ kind: 'lock', id, part_id: p.id, locked: !p.locked });
          }}
        />
      )}
      <div className="edit-row">
        <select
          aria-label="构件用途"
          value={role}
          onChange={(e) => setRole(e.target.value as LinkedPart['role'])}
        >
          {Object.entries(PART_ROLE_LABELS).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        <input
          placeholder="构件名称"
          aria-label="实例构件名称"
          value={name}
          maxLength={64}
          onChange={(e) => rename(e.target.value)}
        />
        <ToolButton
          compact
          label="标注选中范围"
          icon={Plus}
          disabled={!box || !name.trim()}
          onClick={() => {
            if (box)
              send({
                kind: 'mark',
                id,
                part: {
                  id: 'part-' + (parts.length + 1),
                  name: name.trim(),
                  role,
                  bounds: [box.min, box.max],
                  locked: role === 'protected',
                },
              });
          }}
        />
      </div>
      <small>
        {box ? box.min.join(', ') + ' → ' + box.max.join(', ') : '用 B 框选要标注的实例方块'} ·
        锁定可阻止升级覆盖构件
      </small>
    </fieldset>
  );
}
