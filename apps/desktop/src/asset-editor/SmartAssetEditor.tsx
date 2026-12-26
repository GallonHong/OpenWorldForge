import { useMemo, useState } from 'react';
import { CopyCheck, Layers, Trash2, Upload } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import {
  AssetEditorSession,
  buildHarborBridgeMaster,
  HARBOR_BRIDGE_ORIGIN,
  SMART_BRIDGE_CONTRACT_FIXTURE,
  TOWER_BRIDGE_REFERENCE_PROVENANCE,
  annotatePartBox,
  confirmPartAnnotation,
  rejectPartAnnotation,
  type AnnotatePartInput,
  type UpgradePreview,
} from '../../../../packages/client/src/asset-editor';
import { BoxAnnotationForm } from './BoxAnnotationForm';
import { InstanceInspector } from './InstanceInspector';
import { PartTreePanel } from './PartTreePanel';
import './asset-editor.css';

/**
 * Builds an independent S01/S02 demonstration session using the shared `harbor-bridge` fixture.
 * Codex can wire this or pass a live session backed by `AssetLibraryStore` and Rust IPC.
 */
export function createSmartBridgeEditorDemo(): AssetEditorSession {
  const session = new AssetEditorSession();
  const v1 = buildHarborBridgeMaster(1);
  const v2 = buildHarborBridgeMaster(2);
  session.registerMaster(v1);
  session.registerMaster(v2);

  const instA = session.placeLinkedInstance({
    instanceId: SMART_BRIDGE_CONTRACT_FIXTURE.instances[0]!,
    name: '海港桥 A（锁定屋顶与灯）',
    assetId: v1.assetId,
    version: 1,
    origin: HARBOR_BRIDGE_ORIGIN,
  });
  session.placeLinkedInstance({
    instanceId: SMART_BRIDGE_CONTRACT_FIXTURE.instances[1]!,
    name: '海港桥 B（待升级到 v2）',
    assetId: v1.assetId,
    version: 1,
    origin: [20, 60, -8],
  });

  session.setPartLock(instA.instanceId, 'tower-roof', true, '锁定 A 的塔顶');
  session.setPartLock(instA.instanceId, 'lamp-north', true, '锁定煤气灯');
  session.recordManualEdit(instA.instanceId, [1, 11, 1], 'minecraft:gold_block');
  session.select('bridge-b', 'bridge-deck-road');
  return session;
}

export interface SmartAssetEditorProps {
  session?: AssetEditorSession;
  onNotice?: (message: string) => void;
}

/**
 * Standalone Smart Asset Editor workspace component (`智能资产编辑器`).
 * Combines component tree, manual box annotation, instance inspector, version diff preview,
 * duplicate-name confirmation, old-version removal, and provenance badges.
 */
export function SmartAssetEditor({ session: externalSession, onNotice }: SmartAssetEditorProps) {
  const [session] = useState<AssetEditorSession>(
    () => externalSession ?? createSmartBridgeEditorDemo(),
  );
  const [, setTick] = useState(0);
  const [selectedInstanceId, setSelectedInstanceId] = useState<string>(
    () => session.getSelection().instanceId ?? session.listInstances()[0]?.instanceId ?? '',
  );
  const [selectedPartId, setSelectedPartId] = useState<string>(
    () => session.getSelection().partId ?? 'bridge-deck-road',
  );
  const [preview, setPreview] = useState<UpgradePreview | undefined>();
  const [statusMessage, setStatusMessage] = useState('');
  const [confirmOverwriteName, setConfirmOverwriteName] = useState(false);

  const notify = (msg: string) => {
    setStatusMessage(msg);
    onNotice?.(msg);
  };

  const bump = () => setTick((t) => t + 1);

  const instances = session.listInstances();
  const activeInstance = instances.find((i) => i.instanceId === selectedInstanceId) ?? instances[0];
  const masters = useMemo(
    () => session.listMasters(activeInstance?.assetId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session, activeInstance?.assetId, instances.length],
  );
  const activeMaster = activeInstance
    ? session.getMaster(activeInstance.assetId, activeInstance.version)
    : masters[0];
  const selectedPart = activeMaster?.parts.find((p) => p.id === selectedPartId);

  function handleSaveAnnotation(input: AnnotatePartInput) {
    if (!activeMaster) return;
    const nextParts = annotatePartBox(activeMaster.parts, input);
    session.updateMasterParts(activeMaster.assetId, activeMaster.version, nextParts);
    setSelectedPartId(input.id);
    setPreview(undefined);
    bump();
    notify(`已保存构件标注「${input.name}」`);
  }

  function handleToggleLock(instanceId: string, partId: string) {
    const inst = session.getInstance(instanceId);
    if (!inst) return;
    const nextLocked = !inst.partLocks[partId]?.locked;
    session.setPartLock(instanceId, partId, nextLocked, nextLocked ? '用户面板锁定' : undefined);
    setPreview(undefined);
    bump();
    notify(`${nextLocked ? '已锁定' : '已解锁'}构件 ${partId}`);
  }

  function handlePreviewUpgrade(instanceId: string, toVersion: number) {
    const inst = session.getInstance(instanceId);
    if (!inst) return;
    const result = session.previewUpgrade({
      assetId: inst.assetId,
      toVersion,
      targetInstanceIds: [instanceId],
    });
    setPreview(result);
    notify(`已生成 ${inst.name} → v${toVersion} 升级差异预览`);
  }

  function handleApplyUpgrade() {
    if (!preview) return;
    try {
      session.applyUpgrade(preview);
      setPreview(undefined);
      bump();
      notify(`已将 ${preview.affectedInstances.join(', ')} 升级到 v${preview.toVersion}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  }

  function handleOrdinaryPlace(assetId: string, version: number) {
    const blocks = session.placeOrdinary(assetId, version, {
      origin: HARBOR_BRIDGE_ORIGIN,
      rotation: 0,
      mirror: 'none',
    });
    notify(`普通放置模式生成 ${blocks.length} 格快照（不绑定升级关联）`);
  }

  return (
    <div className="ui-workspace ae-root" aria-label="智能资产编辑器">
      <header className="ae-header">
        <div className="ae-header-title">
          <Layers size={16} />
          <strong>智能资产母版与实例工作台</strong>
          <span className="ae-provenance-tag">
            {activeMaster?.provenance.sourceLabel ?? TOWER_BRIDGE_REFERENCE_PROVENANCE.sourceLabel}
          </span>
        </div>
        <div className="ae-header-controls">
          <label className="ae-instance-picker">
            当前实例
            <select
              aria-label="切换编辑实例"
              value={activeInstance?.instanceId ?? ''}
              onChange={(e) => {
                setSelectedInstanceId(e.target.value);
                setPreview(undefined);
              }}
            >
              {instances.map((inst) => (
                <option key={inst.instanceId} value={inst.instanceId}>
                  {inst.name} (v{inst.version})
                </option>
              ))}
            </select>
          </label>
          <label className="ae-check">
            <input
              type="checkbox"
              aria-label="允许覆盖同名资产"
              checked={confirmOverwriteName}
              onChange={(e) => setConfirmOverwriteName(e.target.checked)}
            />
            确认覆盖同名
          </label>
          <ToolButton
            compact
            icon={CopyCheck}
            label="同名校验"
            onClick={() =>
              notify(
                confirmOverwriteName
                  ? '已确认覆盖同名资产，将生成不可变新版本'
                  : '同名资产默认保留为独立条目，勾选“确认覆盖同名”后才可升级版本',
              )
            }
          />
          <ToolButton
            compact
            icon={Upload}
            label="母版 v2"
            onClick={() => {
              if (!activeInstance) return;
              handlePreviewUpgrade(activeInstance.instanceId, masters.at(-1)?.version ?? 2);
            }}
          />
          <ToolButton
            compact
            icon={Trash2}
            label="删除旧版"
            disabled={!activeMaster || masters.length <= 1}
            onClick={() => {
              const oldest = masters[0];
              if (!oldest || masters.length <= 1) return;
              session.deleteMasterVersion(oldest.assetId, oldest.version);
              setPreview(undefined);
              bump();
              notify(
                `已删除母版 ${oldest.assetId}@v${oldest.version}；已有实例仍保留快照可重放与导出`,
              );
            }}
          />
        </div>
      </header>

      {statusMessage && (
        <div className="ae-status-banner" role="status">
          {statusMessage}
        </div>
      )}

      <div className="ae-columns">
        <div className="ae-col-left">
          <PartTreePanel
            parts={activeMaster?.parts ?? []}
            selectedPartId={selectedPartId}
            locks={activeInstance?.partLocks}
            overrides={activeInstance?.overrides}
            onSelectPart={(id) => setSelectedPartId(id)}
            onToggleLock={
              activeInstance
                ? (partId) => handleToggleLock(activeInstance.instanceId, partId)
                : undefined
            }
            onConfirmSuggestion={(partId) => {
              if (!activeMaster) return;
              const next = confirmPartAnnotation(activeMaster.parts, partId);
              session.updateMasterParts(activeMaster.assetId, activeMaster.version, next);
              bump();
              notify(`已确认候选构件 ${partId}`);
            }}
            onRejectSuggestion={(partId) => {
              if (!activeMaster) return;
              const next = rejectPartAnnotation(activeMaster.parts, partId);
              session.updateMasterParts(activeMaster.assetId, activeMaster.version, next);
              bump();
              notify(`已驳回候选构件 ${partId}`);
            }}
          />
          <BoxAnnotationForm
            selectedPart={selectedPart}
            existingParts={activeMaster?.parts ?? []}
            onSave={handleSaveAnnotation}
          />
        </div>

        <div className="ae-col-right">
          <InstanceInspector
            instance={activeInstance}
            master={activeMaster}
            availableVersions={masters.map((m) => m.version)}
            selectedPartId={selectedPartId}
            preview={preview}
            canUndo={session.canUndo}
            canRedo={session.canRedo}
            onToggleLock={handleToggleLock}
            onSetOverride={(instId, partId, val, label) => {
              session.setPartOverride(instId, partId, val, label);
              bump();
              notify(`已设置 ${instId} 的 ${partId} 独立覆盖`);
            }}
            onResetOverride={(instId, partId) => {
              session.resetPartOverride(instId, partId);
              bump();
              notify(`已恢复 ${partId} 继承母版`);
            }}
            onPreviewUpgrade={handlePreviewUpgrade}
            onApplyUpgrade={handleApplyUpgrade}
            onCancelPreview={() => {
              setPreview(undefined);
              notify('已取消升级预览，世界零写入');
            }}
            onUndo={() => {
              const label = session.undo();
              setPreview(undefined);
              bump();
              if (label) notify(`已撤销：${label}`);
            }}
            onRedo={() => {
              const label = session.redo();
              setPreview(undefined);
              bump();
              if (label) notify(`已重做：${label}`);
            }}
            onOrdinaryPlace={handleOrdinaryPlace}
          />
        </div>
      </div>
    </div>
  );
}
