import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  Lock,
  Mountain,
  Plus,
  Power,
  SlidersHorizontal,
  Trash2,
  Unlock,
  Undo2,
  Redo2,
  Check,
  X,
} from 'lucide-react';
import { Foldout, Panel, Property, SearchField, Select, ToolButton, VectorReadout } from '@owf/ui';
import {
  computeDefaultTerrainPlacement,
  type TerrainAction,
  type TerrainBrushTool,
  type TerrainDocument,
  type TerrainFalloff,
  type TerrainLayerState,
  type TerrainObjectState,
  type TerrainSpace,
  type TerrainTarget,
} from '@owf/client';
import './terrain.css';
import { TerrainPanelAreas, type AreaPanelInput } from './TerrainPanelAreas';
import { StreetTools } from './world-planning/terrain-tools/StreetTools';
import { RidgeTools } from './world-planning/terrain-tools/RidgeTools';
import { JointNote } from './world-planning/terrain-tools/JointNote';

interface ParamDraft {
  startX: string;
  startZ: string;
  endX: string;
  endZ: string;
  radius: string;
  strength: string;
  moveX: string;
  moveZ: string;
}

function makeParamDraft(item: TerrainObjectState | TerrainLayerState): ParamDraft {
  return {
    startX: String(item.start[0]),
    startZ: String(item.start[1]),
    endX: String(item.end[0]),
    endZ: String(item.end[1]),
    radius: String(item.radius),
    strength: String(item.strength),
    moveX: '0',
    moveZ: '0',
  };
}

export interface TerrainPanelProps extends AreaPanelInput {
  run?: (action: import('@owf/client').EditAction) => void;
  library?: import('@owf/client').AssetLibraryStore;
  focusGroups?: (ids: number[]) => void;
  sourceLabel: string;
  doc: TerrainDocument;
  tool: TerrainBrushTool;
  radius: number;
  strength: number;
  falloff: TerrainFalloff;
  flattenTarget: number;
  space: TerrainSpace;
  revision: number;
  pending: number;
  canUndo: boolean;
  canRedo: boolean;
  busy: boolean;
  error?: string;
  conflict?: string;
  worldBounds?: { min: [number, number, number]; max: [number, number, number] };
  onToolChange: (tool: TerrainBrushTool) => void;
  onRadiusChange: (radius: number) => void;
  onStrengthChange: (strength: number) => void;
  onFalloffChange: (falloff: TerrainFalloff) => void;
  onFlattenTargetChange: (y: number) => void;
  onSpaceChange: (space: TerrainSpace) => void;
  onAction: (action: TerrainAction) => void;
  onCommit: () => void;
  onCancel: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

const TOOL_LABELS: Record<TerrainBrushTool, string> = {
  raise: '抬高',
  lower: '降低',
  flatten: '定高',
  smooth: '平滑',
};

const FALLOFF_OPTIONS: Record<TerrainFalloff, string> = {
  linear: '线性衰减',
  smooth: '平滑衰减',
};

export function TerrainPanel({
  focusGroups,
  run,
  library,
  data,
  capture,
  initialPage = 'sculpt',
  hit,
  box,
  sourceLabel,
  doc,
  tool,
  radius,
  strength,
  falloff,
  flattenTarget,
  space,
  revision,
  pending,
  canUndo,
  canRedo,
  busy,
  error,
  conflict,
  worldBounds,
  onToolChange,
  onRadiusChange,
  onStrengthChange,
  onFalloffChange,
  onFlattenTargetChange,
  onSpaceChange,
  onAction,
  onCommit,
  onCancel,
  onUndo,
  onRedo,
}: TerrainPanelProps) {
  const [search, setSearch] = useState('');
  const [program, setProgram] = useState<'street' | 'area' | 'district'>(
    data?.edit?.district?.street?.zone ? 'district' : 'street',
  );
  const [newName, setNewName] = useState('');
  const [composing, setComposing] = useState(false);
  const [detachPolicy, setDetachPolicy] = useState<'detach' | 'remove'>('detach');
  const [renameDrafts, setRenameDrafts] = useState<Record<string, string>>({});
  const [selectedTarget, setSelectedTarget] = useState<TerrainTarget | null>(null);
  const [paramDraft, setParamDraft] = useState<ParamDraft | null>(null);

  const selectedObject =
    selectedTarget?.kind === 'object'
      ? (doc.objects.find((o) => o.id === selectedTarget.id) ?? null)
      : null;
  const selectedLayer =
    selectedTarget?.kind === 'layer'
      ? (doc.layers.find((l) => l.id === selectedTarget.id) ?? null)
      : null;
  const selectedItem = selectedObject ?? selectedLayer;

  useEffect(() => {
    if (selectedTarget && !selectedItem) {
      setSelectedTarget(null);
      setParamDraft(null);
    }
  }, [selectedTarget, selectedItem]);

  function selectForEdit(target: TerrainTarget, item: TerrainObjectState | TerrainLayerState) {
    if (selectedTarget && selectedTarget.kind === target.kind && selectedTarget.id === target.id) {
      setSelectedTarget(null);
      setParamDraft(null);
      return;
    }
    setSelectedTarget(target);
    setParamDraft(makeParamDraft(item));
  }

  function applyParamUpdate() {
    if (!selectedTarget || !selectedItem || !paramDraft || selectedItem.locked) return;
    const startX = Number(paramDraft.startX);
    const startZ = Number(paramDraft.startZ);
    const endX = Number(paramDraft.endX);
    const endZ = Number(paramDraft.endZ);
    const nextRadius = Number(paramDraft.radius);
    const nextStrength = Number(paramDraft.strength);
    if (
      ![startX, startZ, endX, endZ, nextRadius, nextStrength].every(Number.isFinite) ||
      nextRadius <= 0 ||
      nextStrength <= 0 ||
      nextStrength > 1
    ) {
      return;
    }
    if (selectedTarget.kind === 'object') {
      onAction({
        op: 'updateObject',
        id: selectedTarget.id,
        start: [startX, startZ],
        end: [endX, endZ],
        radius: nextRadius,
        strength: nextStrength,
      });
    } else {
      onAction({
        op: 'updateStroke',
        id: selectedTarget.id,
        start: [startX, startZ],
        end: [endX, endZ],
        radius: nextRadius,
        strength: nextStrength,
      });
    }
  }

  function applyMoveDelta() {
    if (!selectedTarget || !selectedItem || !paramDraft || selectedItem.locked) return;
    const dx = Number(paramDraft.moveX);
    const dz = Number(paramDraft.moveZ);
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || (dx === 0 && dz === 0)) return;
    if (selectedTarget.kind === 'object') {
      onAction({ op: 'moveObject', id: selectedTarget.id, delta: [dx, dz] });
      setParamDraft({
        ...paramDraft,
        startX: String(selectedItem.start[0] + dx),
        startZ: String(selectedItem.start[1] + dz),
        endX: String(selectedItem.end[0] + dx),
        endZ: String(selectedItem.end[1] + dz),
        moveX: '0',
        moveZ: '0',
      });
    } else {
      onAction({
        op: 'updateStroke',
        id: selectedTarget.id,
        start: [selectedItem.start[0] + dx, selectedItem.start[1] + dz],
        end: [selectedItem.end[0] + dx, selectedItem.end[1] + dz],
      });
      setParamDraft({
        ...paramDraft,
        startX: String(selectedItem.start[0] + dx),
        startZ: String(selectedItem.start[1] + dz),
        endX: String(selectedItem.end[0] + dx),
        endZ: String(selectedItem.end[1] + dz),
        moveX: '0',
        moveZ: '0',
      });
    }
  }

  const spaceValue = space.kind === 'world' ? 'world' : `object:${space.object_id}`;
  const spaceOptions: Record<string, string> = { world: '固定在原地' };
  for (const obj of doc.objects) {
    spaceOptions[`object:${obj.id}`] = `跟随这座山 · ${obj.name}`;
  }

  const query = search.trim().toLowerCase();
  const filteredObjects = doc.objects.filter((o) => !query || o.name.toLowerCase().includes(query));
  const filteredLayers = doc.layers.filter((l) => !query || l.name.toLowerCase().includes(query));

  function handleAddRidge() {
    const name = newName.trim() || `山脊 ${doc.objects.length + 1}`;
    const placement = computeDefaultTerrainPlacement(worldBounds, flattenTarget);
    onAction({
      op: 'addObject',
      name,
      start: placement.ridgeStart,
      end: placement.ridgeEnd,
      radius: Math.max(2, radius),
      strength,
      falloff,
      blend: { mode: 'raiseTo', target: placement.ridgeTargetY },
    });
    setNewName('');
  }

  function handleAddLayer() {
    const name = newName.trim() || `${TOOL_LABELS[tool]}层 ${doc.layers.length + 1}`;
    const placement = computeDefaultTerrainPlacement(worldBounds, flattenTarget);
    const pt: [number, number] = space.kind === 'world' ? placement.center : [0, 0];
    onAction({
      op: 'addStroke',
      name,
      start: pt,
      end: pt,
      radius,
      strength,
      falloff,
      blend:
        tool === 'raise'
          ? { mode: 'offset', amount: 2 }
          : tool === 'lower'
            ? { mode: 'offset', amount: -2 }
            : tool === 'flatten'
              ? { mode: 'set', target: placement.suggestedFlattenY }
              : { mode: 'smooth', kernel_radius: 2, iterations: 1 },
      space,
    });
    setNewName('');
  }

  return (
    <Panel
      icon={Mountain}
      label={
        initialPage === 'sculpt'
          ? '地形图层与雕刻'
          : initialPage === 'ecology'
            ? '生态与林区'
            : '程序化地形'
      }
    >
      <div className="terrain-status-bar" role="status">
        <span>{sourceLabel}</span>
        <span>r{revision}</span>
      </div>

      {pending > 0 && (initialPage === 'sculpt' || !data?.edit) && (
        <div className="terrain-pending-bar" role="region" aria-label="地形候选预览">
          <span>待应用候选：{pending} 格</span>
          <div className="terrain-btn-row">
            <ToolButton
              icon={Check}
              label="应用"
              shortcut="Enter"
              onClick={onCommit}
              disabled={busy}
            />
            <ToolButton icon={X} label="取消" shortcut="Esc" onClick={onCancel} disabled={busy} />
          </div>
        </div>
      )}
      {!!pending && <JointNote street={data?.edit?.district?.street} />}

      {!error && conflict?.startsWith('圈地预览 · ') ? (
        <p role="status" className="terrain-hint">
          {conflict}
        </p>
      ) : (
        (error || (!pending && conflict)) && (
          <div className="terrain-error" role="alert">
            {error || conflict}
          </div>
        )
      )}

      <div className="terrain-btn-row">
        <ToolButton
          icon={Undo2}
          label="撤销"
          onClick={onUndo}
          disabled={busy || pending > 0 || !canUndo}
        />
        <ToolButton
          icon={Redo2}
          label="重做"
          onClick={onRedo}
          disabled={busy || pending > 0 || !canRedo}
        />
      </div>

      {initialPage === 'procedural' && (
        <div className="terrain-btn-row">
          <button
            className="terrain-tool-chip"
            aria-pressed={program === 'street'}
            disabled={busy || !!pending}
            onClick={() => setProgram('street')}
          >
            画路径
          </button>
          <button
            className="terrain-tool-chip"
            aria-pressed={program === 'area'}
            disabled={busy || !!pending}
            onClick={() => setProgram('area')}
          >
            圈区域
          </button>
          <button
            className="terrain-tool-chip"
            aria-pressed={program === 'district'}
            disabled={busy || !!pending}
            onClick={() => setProgram('district')}
          >
            圈街区
          </button>
        </div>
      )}
      {initialPage === 'procedural' && program !== 'area' ? (
        <StreetTools
          {...{ data, capture, box, run, library, focusGroups }}
          zoned={program === 'district'}
          disabled={busy || !!pending}
        />
      ) : initialPage !== 'sculpt' ? (
        <TerrainPanelAreas
          {...{ data, capture, hit, box, initialPage, doc, onAction, library }}
          disabled={busy || pending > 0}
        />
      ) : (
        <>
          <Foldout label="视口笔刷">
            <div className="terrain-tool-grid" role="group" aria-label="雕刻笔刷类型">
              {(Object.keys(TOOL_LABELS) as TerrainBrushTool[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  className="terrain-tool-chip"
                  aria-pressed={tool === id}
                  data-tool={id}
                  onClick={() => onToolChange(id)}
                >
                  {TOOL_LABELS[id]}
                </button>
              ))}
            </div>

            <Property label="半径（格）">
              <input
                aria-label="笔刷半径"
                type="range"
                min={1}
                max={16}
                step={0.5}
                value={radius}
                onChange={(e) => onRadiusChange(Number(e.target.value))}
              />
              <span className="terrain-num">{radius.toFixed(1)}</span>
            </Property>

            <Property label="强度">
              <input
                aria-label="笔刷强度"
                type="range"
                min={0.05}
                max={1}
                step={0.05}
                value={strength}
                onChange={(e) => onStrengthChange(Number(e.target.value))}
              />
              <span className="terrain-num">{Math.round(strength * 100)}%</span>
            </Property>

            <Property label="定高目标 Y">
              <input
                aria-label="定高目标高度"
                type="number"
                className="terrain-input"
                value={flattenTarget}
                onChange={(e) => onFlattenTargetChange(Number(e.target.value))}
              />
            </Property>

            <Property label="衰减">
              <Select
                icon={Mountain}
                label="笔刷衰减"
                options={FALLOFF_OPTIONS}
                value={falloff}
                onChange={onFalloffChange}
              />
            </Property>

            <Property label="笔触空间">
              <Select
                icon={Mountain}
                label="笔触空间"
                options={spaceOptions}
                value={spaceValue}
                onChange={(val) => {
                  if (val === 'world') onSpaceChange({ kind: 'world' });
                  else
                    onSpaceChange({
                      kind: 'object',
                      object_id: Number(val.slice('object:'.length)),
                    });
                }}
              />
            </Property>
            <p className="terrain-hint">
              在视口拖动雕刻，松手应用整笔。拖动中按 Esc 取消，完成后可撤销。
              {data?.edit && '绿色填高，橙色挖低，红色表示需调整。'}
            </p>
          </Foldout>

          {data?.edit && (
            <RidgeTools
              {...{ capture, doc, onAction, radius, falloff }}
              name={newName}
              disabled={busy || !!pending}
              selected={selectedObject}
              choose={(item) => {
                setSelectedTarget({ kind: 'object', id: item.id });
                setParamDraft(makeParamDraft(item));
              }}
            />
          )}
          <Foldout label="新建与筛选">
            <div className="terrain-create-row">
              <input
                type="text"
                className="terrain-input"
                aria-label="图层或山脊名称"
                placeholder="输入中文名称…"
                value={newName}
                onCompositionStart={() => setComposing(true)}
                onCompositionEnd={() => setComposing(false)}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !composing && !e.nativeEvent.isComposing) {
                    handleAddLayer();
                  }
                }}
              />
            </div>
            <div className="terrain-btn-row">
              <ToolButton
                icon={Plus}
                label="新建山脊"
                onClick={handleAddRidge}
                disabled={busy || pending > 0}
              />
              <ToolButton
                icon={Plus}
                label="新建图层"
                onClick={handleAddLayer}
                disabled={busy || pending > 0}
              />
            </div>
            <SearchField label="筛选山脊或图层" value={search} onChange={setSearch} />
          </Foldout>

          <Foldout label={`山脊对象 (${filteredObjects.length})`}>
            <Property label="删除策略">
              <Select
                icon={Trash2}
                label="删除山脊时附着笔触"
                options={{ detach: '转为世界空间', remove: '随山脊删除' }}
                value={detachPolicy}
                onChange={setDetachPolicy}
              />
            </Property>
            {filteredObjects.length === 0 ? (
              <p className="terrain-hint">暂无山脊对象</p>
            ) : (
              <ul className="terrain-list" aria-label="山脊对象列表">
                {filteredObjects.map((obj) => {
                  const draftKey = `obj:${obj.id}`;
                  return (
                    <li key={obj.id} className="terrain-item" data-locked={obj.locked}>
                      <div className="terrain-item-head">
                        <input
                          type="text"
                          className="terrain-input"
                          aria-label={`重命名山脊 ${obj.name}`}
                          value={renameDrafts[draftKey] ?? obj.name}
                          disabled={obj.locked}
                          onCompositionStart={() => setComposing(true)}
                          onCompositionEnd={() => setComposing(false)}
                          onChange={(e) =>
                            setRenameDrafts((prev) => ({ ...prev, [draftKey]: e.target.value }))
                          }
                          onBlur={() => {
                            const draft = (renameDrafts[draftKey] ?? obj.name).trim();
                            if (draft && draft !== obj.name && !obj.locked) {
                              onAction({ op: 'updateObject', id: obj.id, name: draft });
                            }
                          }}
                        />
                      </div>
                      <VectorReadout values={[obj.start[0], 0, obj.start[1]]} />
                      <div className="terrain-item-actions">
                        <ToolButton
                          compact
                          icon={SlidersHorizontal}
                          label={`编辑参数 ${obj.name}`}
                          active={selectedTarget?.kind === 'object' && selectedTarget.id === obj.id}
                          disabled={busy || pending > 0}
                          onClick={() => selectForEdit({ kind: 'object', id: obj.id }, obj)}
                        />
                        <button
                          type="button"
                          className="terrain-mini-btn"
                          aria-label={`西移32格 ${obj.name}`}
                          disabled={busy || pending > 0 || obj.locked}
                          onClick={() =>
                            onAction({ op: 'moveObject', id: obj.id, delta: [-32, 0] })
                          }
                        >
                          西移32
                        </button>
                        <ToolButton
                          compact
                          icon={obj.hidden ? EyeOff : Eye}
                          label={obj.hidden ? `显示 ${obj.name}` : `隐藏 ${obj.name}`}
                          active={obj.hidden}
                          disabled={busy || pending > 0 || obj.locked}
                          onClick={() =>
                            onAction({ op: 'updateObject', id: obj.id, hidden: !obj.hidden })
                          }
                        />
                        <ToolButton
                          compact
                          icon={Power}
                          label={obj.enabled ? `停用 ${obj.name}` : `启用 ${obj.name}`}
                          active={!obj.enabled}
                          disabled={busy || pending > 0 || obj.locked}
                          onClick={() =>
                            onAction({ op: 'updateObject', id: obj.id, enabled: !obj.enabled })
                          }
                        />
                        <ToolButton
                          compact
                          icon={obj.locked ? Lock : Unlock}
                          label={obj.locked ? `解锁 ${obj.name}` : `锁定 ${obj.name}`}
                          active={obj.locked}
                          disabled={busy || pending > 0}
                          onClick={() =>
                            onAction({
                              op: 'setLock',
                              target: { kind: 'object', id: obj.id },
                              locked: !obj.locked,
                            })
                          }
                        />
                        <ToolButton
                          compact
                          icon={Trash2}
                          label={`删除 ${obj.name}`}
                          disabled={busy || pending > 0 || obj.locked}
                          onClick={() =>
                            onAction({
                              op: 'deleteObject',
                              id: obj.id,
                              detach_to_world: detachPolicy === 'detach',
                            })
                          }
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Foldout>

          <Foldout label={`地形图层 (${filteredLayers.length})`}>
            {filteredLayers.length === 0 ? (
              <p className="terrain-hint">在视口拖动笔刷或点击「新建图层」开始雕刻</p>
            ) : (
              <ul className="terrain-list" aria-label="地形图层列表">
                {filteredLayers.map((layer) => {
                  const realIdx = doc.layers.findIndex((l) => l.id === layer.id);
                  const draftKey = `layer:${layer.id}`;
                  const spaceTag =
                    layer.space.kind === 'world'
                      ? '世界空间'
                      : `绑定山脊 #${layer.space.object_id}`;
                  return (
                    <li key={layer.id} className="terrain-item" data-locked={layer.locked}>
                      <div className="terrain-item-head">
                        <input
                          type="text"
                          className="terrain-input"
                          aria-label={`重命名图层 ${layer.name}`}
                          value={renameDrafts[draftKey] ?? layer.name}
                          disabled={layer.locked}
                          onCompositionStart={() => setComposing(true)}
                          onCompositionEnd={() => setComposing(false)}
                          onChange={(e) =>
                            setRenameDrafts((prev) => ({ ...prev, [draftKey]: e.target.value }))
                          }
                          onBlur={() => {
                            const draft = (renameDrafts[draftKey] ?? layer.name).trim();
                            if (draft && draft !== layer.name && !layer.locked) {
                              onAction({ op: 'updateStroke', id: layer.id, name: draft });
                            }
                          }}
                        />
                      </div>
                      <div className="terrain-item-meta">
                        <span>{spaceTag}</span>
                        <span>
                          {layer.hidden ? '临时隐藏' : layer.enabled ? '已启用' : '已停用'} ·{' '}
                          {Math.round(layer.strength * 100)}%
                        </span>
                      </div>
                      <div className="terrain-item-actions">
                        <ToolButton
                          compact
                          icon={SlidersHorizontal}
                          label={`编辑参数 ${layer.name}`}
                          active={
                            selectedTarget?.kind === 'layer' && selectedTarget.id === layer.id
                          }
                          disabled={busy || pending > 0}
                          onClick={() => selectForEdit({ kind: 'layer', id: layer.id }, layer)}
                        />
                        <ToolButton
                          compact
                          icon={ArrowUp}
                          label={`上移 ${layer.name}`}
                          disabled={busy || pending > 0 || realIdx <= 0}
                          onClick={() =>
                            onAction({ op: 'reorderStroke', id: layer.id, to_index: realIdx - 1 })
                          }
                        />
                        <ToolButton
                          compact
                          icon={ArrowDown}
                          label={`下移 ${layer.name}`}
                          disabled={busy || pending > 0 || realIdx >= doc.layers.length - 1}
                          onClick={() =>
                            onAction({ op: 'reorderStroke', id: layer.id, to_index: realIdx + 1 })
                          }
                        />
                        <ToolButton
                          compact
                          icon={layer.hidden ? EyeOff : Eye}
                          label={layer.hidden ? `显示 ${layer.name}` : `隐藏 ${layer.name}`}
                          active={layer.hidden}
                          disabled={busy || pending > 0 || layer.locked}
                          onClick={() =>
                            onAction({ op: 'updateStroke', id: layer.id, hidden: !layer.hidden })
                          }
                        />
                        <ToolButton
                          compact
                          icon={Power}
                          label={layer.enabled ? `停用 ${layer.name}` : `启用 ${layer.name}`}
                          active={!layer.enabled}
                          disabled={busy || pending > 0 || layer.locked}
                          onClick={() =>
                            onAction({ op: 'updateStroke', id: layer.id, enabled: !layer.enabled })
                          }
                        />
                        <ToolButton
                          compact
                          icon={layer.locked ? Lock : Unlock}
                          label={layer.locked ? `解锁 ${layer.name}` : `锁定 ${layer.name}`}
                          active={layer.locked}
                          disabled={busy || pending > 0}
                          onClick={() =>
                            onAction({
                              op: 'setLock',
                              target: { kind: 'layer', id: layer.id },
                              locked: !layer.locked,
                            })
                          }
                        />
                        <ToolButton
                          compact
                          icon={Trash2}
                          label={`删除 ${layer.name}`}
                          disabled={busy || pending > 0 || layer.locked}
                          onClick={() => onAction({ op: 'deleteStroke', id: layer.id })}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Foldout>

          {selectedItem && selectedTarget && paramDraft && (
            <Foldout label="已选参数编辑">
              <div className="terrain-param-editor" role="region" aria-label="已选地形参数">
                <div className="terrain-item-meta">
                  <span>
                    {selectedTarget.kind === 'object' ? '山脊' : '笔触'}：{selectedItem.name}
                  </span>
                  {selectedItem.locked && <span>已锁定</span>}
                </div>
                <div className="terrain-param-grid">
                  <label className="terrain-param-field">
                    <span>起点 X</span>
                    <input
                      type="number"
                      className="terrain-input"
                      aria-label="起点 X"
                      disabled={selectedItem.locked || busy || pending > 0}
                      value={paramDraft.startX}
                      onChange={(e) => setParamDraft({ ...paramDraft, startX: e.target.value })}
                    />
                  </label>
                  <label className="terrain-param-field">
                    <span>起点 Z</span>
                    <input
                      type="number"
                      className="terrain-input"
                      aria-label="起点 Z"
                      disabled={selectedItem.locked || busy || pending > 0}
                      value={paramDraft.startZ}
                      onChange={(e) => setParamDraft({ ...paramDraft, startZ: e.target.value })}
                    />
                  </label>
                  <label className="terrain-param-field">
                    <span>终点 X</span>
                    <input
                      type="number"
                      className="terrain-input"
                      aria-label="终点 X"
                      disabled={selectedItem.locked || busy || pending > 0}
                      value={paramDraft.endX}
                      onChange={(e) => setParamDraft({ ...paramDraft, endX: e.target.value })}
                    />
                  </label>
                  <label className="terrain-param-field">
                    <span>终点 Z</span>
                    <input
                      type="number"
                      className="terrain-input"
                      aria-label="终点 Z"
                      disabled={selectedItem.locked || busy || pending > 0}
                      value={paramDraft.endZ}
                      onChange={(e) => setParamDraft({ ...paramDraft, endZ: e.target.value })}
                    />
                  </label>
                  <label className="terrain-param-field">
                    <span>半径</span>
                    <input
                      type="number"
                      step={0.5}
                      min={0.5}
                      className="terrain-input"
                      aria-label="参数半径"
                      disabled={selectedItem.locked || busy || pending > 0}
                      value={paramDraft.radius}
                      onChange={(e) => setParamDraft({ ...paramDraft, radius: e.target.value })}
                    />
                  </label>
                  <label className="terrain-param-field">
                    <span>强度</span>
                    <input
                      type="number"
                      step={0.05}
                      min={0.05}
                      max={1}
                      className="terrain-input"
                      aria-label="参数强度"
                      disabled={selectedItem.locked || busy || pending > 0}
                      value={paramDraft.strength}
                      onChange={(e) => setParamDraft({ ...paramDraft, strength: e.target.value })}
                    />
                  </label>
                </div>
                <div className="terrain-btn-row">
                  <button
                    type="button"
                    className="terrain-mini-btn"
                    disabled={selectedItem.locked || busy || pending > 0}
                    onClick={applyParamUpdate}
                  >
                    更新参数
                  </button>
                </div>
                <div className="terrain-param-grid">
                  <label className="terrain-param-field">
                    <span>位移 ΔX</span>
                    <input
                      type="number"
                      className="terrain-input"
                      aria-label="位移 ΔX"
                      disabled={selectedItem.locked || busy || pending > 0}
                      value={paramDraft.moveX}
                      onChange={(e) => setParamDraft({ ...paramDraft, moveX: e.target.value })}
                    />
                  </label>
                  <label className="terrain-param-field">
                    <span>位移 ΔZ</span>
                    <input
                      type="number"
                      className="terrain-input"
                      aria-label="位移 ΔZ"
                      disabled={selectedItem.locked || busy || pending > 0}
                      value={paramDraft.moveZ}
                      onChange={(e) => setParamDraft({ ...paramDraft, moveZ: e.target.value })}
                    />
                  </label>
                </div>
                <div className="terrain-btn-row">
                  <button
                    type="button"
                    className="terrain-mini-btn"
                    disabled={selectedItem.locked || busy || pending > 0}
                    onClick={applyMoveDelta}
                  >
                    应用位移
                  </button>
                </div>
                {selectedItem.locked && (
                  <p className="terrain-hint">对象已锁定，解锁后可修改参数。</p>
                )}
              </div>
            </Foldout>
          )}
        </>
      )}
    </Panel>
  );
}
