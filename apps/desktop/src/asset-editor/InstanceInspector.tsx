import { useState } from 'react';
import {
  ArrowUpCircle,
  CheckCircle2,
  History,
  Lock,
  Redo2,
  RotateCcw,
  SlidersHorizontal,
  TriangleAlert,
  Undo2,
  X,
} from 'lucide-react';
import { Foldout, Panel, Property, ToolButton, VectorReadout } from '@owf/ui';
import {
  PART_ROLE_LABELS,
  type SmartInstance,
  type SmartMasterVersion,
  type UpgradePreview,
} from '../../../../packages/client/src/asset-editor';

export interface InstanceInspectorProps {
  instance?: SmartInstance;
  master?: SmartMasterVersion;
  availableVersions: readonly number[];
  selectedPartId?: string;
  preview?: UpgradePreview;
  canUndo: boolean;
  canRedo: boolean;
  onToggleLock: (instanceId: string, partId: string) => void;
  onSetOverride: (instanceId: string, partId: string, value: string, label: string) => void;
  onResetOverride: (instanceId: string, partId: string) => void;
  onPreviewUpgrade: (instanceId: string, toVersion: number) => void;
  onApplyUpgrade: () => void;
  onCancelPreview: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onOrdinaryPlace?: (assetId: string, version: number) => void;
}

/**
 * Instance inspector (`实例详情`).
 * Shows bound master version, per-part override source, lock controls, 3-way upgrade diff,
 * conflict coordinates, and undo/redo/cancel actions.
 */
export function InstanceInspector({
  instance,
  master,
  availableVersions,
  selectedPartId,
  preview,
  canUndo,
  canRedo,
  onToggleLock,
  onSetOverride,
  onResetOverride,
  onPreviewUpgrade,
  onApplyUpgrade,
  onCancelPreview,
  onUndo,
  onRedo,
  onOrdinaryPlace,
}: InstanceInspectorProps) {
  const [overrideDraft, setOverrideDraft] = useState('minecraft:lantern');
  const [targetVersion, setTargetVersion] = useState<number>(() => {
    const latest = availableVersions.at(-1);
    return latest ?? instance?.version ?? 1;
  });

  if (!instance) {
    return (
      <Panel label="实例详情" icon={SlidersHorizontal}>
        <p className="ae-empty">请选择场景中的关联实例以查看母版版本、覆盖来源与升级差异。</p>
      </Panel>
    );
  }

  const activePart =
    master?.parts.find((p) => p.id === selectedPartId) ??
    master?.parts.find((p) => p.mutable) ??
    master?.parts[0];
  const lockState = activePart ? instance.partLocks[activePart.id] : undefined;
  const overrideState = activePart ? instance.overrides[activePart.id] : undefined;
  const manualForPart = activePart
    ? instance.manualCells.filter((m) => m.partId === activePart.id)
    : [];

  const sourceLabel = lockState?.locked
    ? `已锁定（${lockState.reason ?? '禁止升级覆写'}）`
    : manualForPart.length > 0
      ? `手工修改（${manualForPart.length} 格玩家编辑）`
      : overrideState
        ? `${overrideState.label}（${overrideState.value}）`
        : `继承自母版 v${instance.version}`;

  return (
    <Panel
      label="实例详情"
      icon={SlidersHorizontal}
      actions={
        <div className="ae-btn-row">
          <ToolButton compact icon={Undo2} label="撤销" disabled={!canUndo} onClick={onUndo} />
          <ToolButton compact icon={Redo2} label="重做" disabled={!canRedo} onClick={onRedo} />
        </div>
      }
    >
      <Foldout label="实例与母版绑定" initial>
        <Property label="实例名称">
          <span>
            {instance.name} <code>({instance.instanceId})</code>
          </span>
        </Property>
        <Property label="母版版本">
          <span>
            {instance.assetId} · <strong>v{instance.version}</strong>
            {instance.libraryRecordRemoved && (
              <span className="ae-badge-warn"> · 库记录已删除（仍可重放/导出）</span>
            )}
          </span>
        </Property>
        <Property label="放置原点">
          <VectorReadout values={instance.transform.origin} />
        </Property>
        <Property label="方位变换">
          <span>
            旋转 {instance.transform.rotation}° · 镜像{' '}
            {instance.transform.mirror === 'none' ? '无' : instance.transform.mirror.toUpperCase()}
          </span>
        </Property>
        <Property label="手改格数">
          <span>{instance.manualCells.length} 格受保护</span>
        </Property>
      </Foldout>

      {activePart && (
        <Foldout label={`构件覆盖来源 · ${activePart.name}`} initial>
          <Property label="构件类型">
            <span>
              {PART_ROLE_LABELS[activePart.role]} · <code>{activePart.id}</code>
            </span>
          </Property>
          <Property label="当前来源">
            <span className="ae-source-readout">{sourceLabel}</span>
          </Property>
          <Property label="独立覆盖">
            <div className="ae-inline-edit">
              <input
                type="text"
                className="ae-input"
                aria-label="实例覆盖材料值"
                value={overrideDraft}
                disabled={Boolean(lockState?.locked)}
                onChange={(e) => setOverrideDraft(e.target.value)}
              />
              <ToolButton
                compact
                icon={SlidersHorizontal}
                label="应用覆盖"
                disabled={Boolean(lockState?.locked) || !overrideDraft.trim()}
                onClick={() =>
                  onSetOverride(
                    instance.instanceId,
                    activePart.id,
                    overrideDraft.trim(),
                    '本实例覆盖',
                  )
                }
              />
              {overrideState && (
                <ToolButton
                  compact
                  icon={RotateCcw}
                  label="恢复继承"
                  onClick={() => onResetOverride(instance.instanceId, activePart.id)}
                />
              )}
            </div>
          </Property>
          <div className="ae-btn-row">
            <ToolButton
              icon={Lock}
              active={Boolean(lockState?.locked)}
              label={lockState?.locked ? '解除构件锁定' : '锁定此构件'}
              onClick={() => onToggleLock(instance.instanceId, activePart.id)}
            />
            {onOrdinaryPlace && (
              <ToolButton
                icon={History}
                label="普通放置副本（非关联）"
                onClick={() => onOrdinaryPlace(instance.assetId, instance.version)}
              />
            )}
          </div>
        </Foldout>
      )}

      <Foldout label="母版升级与三方差异" initial>
        <Property label="目标版本">
          <div className="ae-inline-edit">
            <select
              className="ae-input"
              aria-label="选择升级目标版本"
              value={targetVersion}
              onChange={(e) => setTargetVersion(Number(e.target.value))}
            >
              {availableVersions.map((v) => (
                <option key={v} value={v}>
                  v{v}
                  {v === instance.version ? '（当前）' : ''}
                </option>
              ))}
            </select>
            <ToolButton
              icon={ArrowUpCircle}
              label={`预览升级 (${instance.name})`}
              onClick={() => onPreviewUpgrade(instance.instanceId, targetVersion)}
            />
          </div>
        </Property>

        {preview && (
          <div className="ae-diff-box" aria-label="升级差异报告">
            <div className="ae-diff-summary">
              <span>
                版本：v{preview.fromVersion} → v{preview.toVersion}
              </span>
              <span>候选改动：{preview.candidateBlocks.length} 格</span>
              <span>保留：{preview.preservedCoords.length} 格</span>
              <span className={preview.conflictCoords.length ? 'ae-text-err' : 'ae-text-ok'}>
                冲突：{preview.conflictCoords.length} 处
              </span>
            </div>

            {preview.skippedInstances.length > 0 && (
              <div className="ae-diff-note">
                未选保持原版：
                {preview.skippedInstances.map((s) => `${s.instanceId}（${s.reason}）`).join('；')}
              </div>
            )}

            <ul className="ae-diff-list">
              {preview.partDiffs.map((d) => (
                <li key={d.partId} className={`diff-${d.status}`}>
                  <span>{d.partName}</span>
                  <code>{d.status}</code>
                  <small>变动 {d.changedCells} 格</small>
                </li>
              ))}
            </ul>

            {preview.conflictCoords.length > 0 && (
              <div className="ae-error" role="alert">
                <TriangleAlert size={14} />
                <div>
                  {preview.conflictCoords.map((c, idx) => (
                    <div key={idx}>{c.detail}</div>
                  ))}
                </div>
              </div>
            )}

            <div className="ae-btn-row">
              <button
                type="button"
                className="ae-primary-btn"
                disabled={!preview.canApply}
                onClick={onApplyUpgrade}
              >
                <CheckCircle2 size={14} />
                应用到选中实例
              </button>
              <ToolButton icon={X} label="取消预览" onClick={onCancelPreview} />
            </div>
          </div>
        )}
      </Foldout>
    </Panel>
  );
}
