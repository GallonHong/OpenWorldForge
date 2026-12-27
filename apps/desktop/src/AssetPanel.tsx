import { Detachable } from './workspace/Detachable';
import { useEffect, useRef, useState } from 'react';
import {
  FilePlus2,
  FlipHorizontal2,
  FlipVertical2,
  Package,
  RotateCw,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import {
  MAX_ASSETS,
  type AssetMeta,
  type EditAction,
  type Orientation,
  type PlacementStats,
  type XYZ,
} from '@owf/client';
import type { BlockHit } from '@owf/viewport';
import { ToolButton } from '@owf/ui';
import { EntityDetails } from './EntityDetails';
import { LinkedPanel } from './LinkedPanel';
import type { LinkedSource, LinkedInfo, Selection } from '@owf/client';

function formatBytes(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

function centerAnchor(size: XYZ): XYZ {
  return [Math.floor(size[0] / 2), 0, Math.floor(size[2] / 2)];
}

export function AssetPanel({
  desktop,
  busy,
  pending,
  scenePlatform,
  assets,
  masters,
  instances,
  box,
  selectBox,
  librarySelection,
  placement,
  hit,
  defaultTarget,
  onImport,
  onRemove,
  onClear,
  onRun,
}: {
  desktop: boolean;
  busy: boolean;
  pending: number;
  scenePlatform: 'java' | 'bedrock';
  assets: readonly AssetMeta[];
  masters: ReadonlyMap<number, LinkedSource>;
  instances: LinkedInfo[];
  box: Selection | null;
  selectBox: (box: Selection) => void;
  librarySelection?: { id: number; target: XYZ };
  placement: PlacementStats | undefined;
  hit: BlockHit | null;
  defaultTarget: XYZ;
  onImport: (file: File) => void;
  onRemove: (assetId: number) => void;
  onClear: () => void;
  onRun: (action: EditAction) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [selectedId, setSelectedId] = useState<number>();
  const [target, setTarget] = useState<XYZ>(defaultTarget);
  const [anchorMode, setAnchorMode] = useState<'min' | 'center' | 'custom'>('min');
  const [customAnchor, setCustomAnchor] = useState<XYZ>([0, 0, 0]);
  const [orientation, setOrientation] = useState<Orientation>({
    rotation: 0,
    mirror: 'none',
    include_air: false,
  });
  const [emptyOnly, setEmptyOnly] = useState(true);
  const [allowPartial, setAllowPartial] = useState(false);
  useEffect(() => {
    if (!librarySelection) return;
    setSelectedId(librarySelection.id);
    setTarget(librarySelection.target);
    setAnchorMode('min');
    setOrientation({ rotation: 0, mirror: 'none', include_air: false });
    setEmptyOnly(true);
    setAllowPartial(false);
  }, [librarySelection]);

  const active = assets.find((a) => a.id === selectedId) ?? assets[assets.length - 1];
  const master = active ? masters.get(active.id) : undefined;
  const bridgeLabel = !active
    ? ''
    : active.platform === scenePlatform
      ? '同版'
      : active.platform === 'java'
        ? 'Java → 基岩'
        : '基岩 → Java';
  const anchor: XYZ = !active
    ? [0, 0, 0]
    : anchorMode === 'center'
      ? centerAnchor(active.size)
      : anchorMode === 'custom'
        ? customAnchor
        : [0, 0, 0];
  const totalBytes = assets.reduce((sum, a) => sum + a.byte_cost, 0);

  function updateVec(current: XYZ, axis: number, raw: number, setter: (next: XYZ) => void) {
    if (!Number.isInteger(raw)) return;
    const next: XYZ = [...current];
    next[axis] = raw;
    setter(next);
  }

  const detachableContent = (
    <section className="edit-panel asset-panel" aria-label="素材导入与放置">
      <div className="selection-head">
        <Package size={14} />
        <span>放置素材</span>
        <b>
          {assets.length} / {MAX_ASSETS}
        </b>
      </div>
      <div className="edit-row">
        <input
          ref={inputRef}
          type="file"
          hidden
          disabled={!desktop || busy}
          accept=".schem,.litematic,.nbt,.mcstructure"
          aria-label="选择蓝图素材文件"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (file) onImport(file);
          }}
        />
        <ToolButton
          icon={FilePlus2}
          label="导入素材"
          title={
            desktop
              ? '导入 .schem、.litematic、.nbt 或 .mcstructure 作为放置素材（不替换当前场景）'
              : '本地素材导入请使用桌面版'
          }
          disabled={!desktop || busy || assets.length >= MAX_ASSETS}
          onClick={() => inputRef.current?.click()}
        />
        {assets.length > 0 && (
          <ToolButton
            compact
            icon={Trash2}
            label="清空"
            title="清空全部会话素材缓存"
            disabled={busy}
            onClick={() => {
              setSelectedId(undefined);
              onClear();
            }}
          />
        )}
        <span className="tool-summary">
          {totalBytes > 0 ? formatBytes(totalBytes) : '会话缓存'}
        </span>
      </div>

      {assets.length > 0 && active && (
        <>
          <div className="asset-list" role="listbox" aria-label="已导入素材列表">
            {assets.map((asset) => (
              <div
                key={asset.id}
                role="option"
                aria-selected={asset.id === active.id}
                className={asset.id === active.id ? 'asset-item active' : 'asset-item'}
              >
                <button
                  type="button"
                  className="asset-pick"
                  onClick={() => setSelectedId(asset.id)}
                  title={`${asset.name} (${asset.platform}/${asset.format})`}
                >
                  <span>{asset.name}</span>
                  <small>
                    {asset.platform === 'bedrock' ? '基岩' : 'Java'} · {asset.size.join('×')}
                  </small>
                </button>
                <button
                  type="button"
                  className="asset-remove"
                  aria-label={`移除素材 ${asset.name}`}
                  disabled={busy}
                  onClick={() => onRemove(asset.id)}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>

          <div className="tool-summary">
            {bridgeLabel} · {active.format} · 方块 {active.block_count.toLocaleString()} · 空气{' '}
            {active.air_count.toLocaleString()}
            {active.entity_count > 0 ? ` · 实体格 ${active.entity_count}` : ''}
          </div>
          {active.warnings.length > 0 && (
            <div className="asset-warning" role="status">
              <TriangleAlert size={13} />
              <span>{active.warnings[0]}</span>
            </div>
          )}

          <div className="corner">
            <span>目标</span>
            {target.map((v, i) => (
              <label key={i}>
                {'XYZ'[i]}
                <input
                  key={`${i}-${v}`}
                  aria-label={`放置目标${'XYZ'[i]}`}
                  defaultValue={v}
                  type="number"
                  min={-2147483648}
                  max={2147483647}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                  }}
                  onBlur={(e) => {
                    const n = e.currentTarget.valueAsNumber;
                    if (!e.currentTarget.validity.valid || !Number.isInteger(n)) {
                      e.currentTarget.value = String(v);
                      return;
                    }
                    updateVec(target, i, n, setTarget);
                  }}
                />
              </label>
            ))}
          </div>
          {hit && (
            <div className="edit-row">
              <ToolButton
                compact
                icon={Package}
                label={`落到 (${hit.at.join(',')})`}
                disabled={busy || !!pending}
                onClick={() => setTarget([...hit.at])}
              />
            </div>
          )}

          <div className="edit-row">
            <select
              aria-label="放置锚点"
              value={anchorMode}
              onChange={(e) => setAnchorMode(e.target.value as 'min' | 'center' | 'custom')}
            >
              <option value="min">锚点：最小角</option>
              <option value="center">锚点：底面中心</option>
              <option value="custom">锚点：自定义</option>
            </select>
            <ToolButton
              compact
              icon={RotateCw}
              label={`${orientation.rotation}°`}
              title="绕 Y 轴顺时针旋转 90°"
              disabled={busy || !!pending}
              onClick={() =>
                setOrientation((o) => ({
                  ...o,
                  rotation: ((o.rotation + 90) % 360) as 0 | 90 | 180 | 270,
                }))
              }
            />
            <ToolButton
              compact
              icon={FlipHorizontal2}
              label={orientation.mirror === 'x' ? '镜像X' : 'X'}
              active={orientation.mirror === 'x'}
              disabled={busy || !!pending}
              onClick={() =>
                setOrientation((o) => ({ ...o, mirror: o.mirror === 'x' ? 'none' : 'x' }))
              }
            />
            <ToolButton
              compact
              icon={FlipVertical2}
              label={orientation.mirror === 'z' ? '镜像Z' : 'Z'}
              active={orientation.mirror === 'z'}
              disabled={busy || !!pending}
              onClick={() =>
                setOrientation((o) => ({ ...o, mirror: o.mirror === 'z' ? 'none' : 'z' }))
              }
            />
          </div>

          {anchorMode === 'custom' && (
            <div className="corner">
              <span>锚点</span>
              {customAnchor.map((v, i) => (
                <label key={i}>
                  {'XYZ'[i]}
                  <input
                    key={`${i}-${v}`}
                    aria-label={`自定义锚点${'XYZ'[i]}`}
                    defaultValue={v}
                    type="number"
                    min={0}
                    max={Math.max(0, active.size[i]! - 1)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                    onBlur={(e) => {
                      const n = e.currentTarget.valueAsNumber;
                      if (!e.currentTarget.validity.valid || !Number.isInteger(n)) {
                        e.currentTarget.value = String(v);
                        return;
                      }
                      updateVec(customAnchor, i, n, setCustomAnchor);
                    }}
                  />
                </label>
              ))}
            </div>
          )}

          <div className="edit-row flags">
            <label>
              <input
                type="checkbox"
                checked={orientation.include_air}
                disabled={busy || !!pending}
                onChange={(e) =>
                  setOrientation((o) => ({ ...o, include_air: e.currentTarget.checked }))
                }
              />
              包含空气
            </label>
            <label>
              <input
                type="checkbox"
                checked={emptyOnly}
                disabled={busy || !!pending}
                onChange={(e) => setEmptyOnly(e.currentTarget.checked)}
              />
              仅填空位
            </label>
          </div>
          <div className="edit-row">
            <label title="默认严格模式阻止整批提交；勾选后仅跳过无法无损映射的格（不清空目标）">
              <input
                type="checkbox"
                checked={allowPartial}
                disabled={busy || !!pending}
                onChange={(e) => setAllowPartial(e.currentTarget.checked)}
              />
              仅放置可靠部分（跳过未映射格）
            </label>
          </div>

          {placement && (
            <>
              <div className="placement-stats" role="status">
                <span>新增 {placement.added}</span>
                <span>替换 {placement.replaced}</span>
                <span>挖空 {placement.cleared}</span>
                <span>跳过 {placement.skipped}</span>
                {placement.conflicts > 0 && (
                  <span className="conflict">
                    冲突 {placement.conflicts}
                    {placement.first_conflict ? ` @(${placement.first_conflict.join(',')})` : ''}
                  </span>
                )}
              </div>
              <EntityDetails placement={placement} />
            </>
          )}
          {placement?.issues && placement.issues.length > 0 && (
            <details className="asset-issues">
              <summary>跨版/实体跳过明细（{placement.issues.length} 类）</summary>
              <ul>
                {placement.issues.map((issue, idx) => (
                  <li key={idx}>
                    {issue.reason}（{issue.count} 格，示例 {issue.sample_block}，源{' '}
                    {issue.source_local.join(',')} → 目标 {issue.target_world.join(',')}）
                  </li>
                ))}
              </ul>
            </details>
          )}

          <div className="edit-row">
            <ToolButton
              icon={Package}
              label="预览放置"
              disabled={busy || !!pending}
              onClick={() =>
                onRun({
                  action: 'tool',
                  tool: {
                    mode: 'place',
                    asset_id: active.id,
                    asset_version: active.version,
                    target,
                    anchor,
                    orientation,
                    empty: emptyOnly,
                    allow_partial: allowPartial,
                  },
                })
              }
            />
            {master && (
              <ToolButton
                icon={Package}
                label="关联放置"
                disabled={
                  busy || !!pending || active.platform !== scenePlatform || active.entity_count > 0
                }
                title="只放入空位，保留母版关联，不含实体或附加层"
                onClick={() =>
                  onRun({
                    action: 'instance',
                    op: {
                      kind: 'place',
                      ...master,
                      target,
                      anchor,
                      orientation: { ...orientation, include_air: false },
                    },
                  })
                }
              />
            )}
          </div>
          {master && (
            <small>
              母版 · {master.name} v{master.version} · 关联仅填空位
            </small>
          )}
        </>
      )}
      {instances.length > 0 && (
        <LinkedPanel
          instances={instances}
          master={master}
          box={box}
          selectBox={selectBox}
          disabled={busy || !!pending}
          run={onRun}
        />
      )}
    </section>
  );
  return (
    <Detachable id="assets" title="素材导入与放置">
      {detachableContent}
    </Detachable>
  );
}
