import { AlertTriangle, ShieldCheck } from 'lucide-react';
import { Foldout, Property } from '@owf/ui';
import {
  formatPreviewStatus,
  LOCKED_LAMP_NORTH_COORD,
  PROTECTED_TREE_COORD,
  SHOP_INVENTORY_COORD,
  SHOP_MODIFIED_WINDOW_COORD,
  type DistrictPreview,
} from '../../../../packages/client/src/district-scenarios';

export interface PartitionDiffPanelProps {
  preview: DistrictPreview | null;
  riverbend?: boolean;
}

export function PartitionDiffPanel({ preview, riverbend = true }: PartitionDiffPanelProps) {
  return (
    <Foldout label="分区差异与保护对象（规范页序）">
      {preview ? (
        <>
          <div className="ds-status" data-ok={preview.ok} role="status">
            {formatPreviewStatus(preview)}
          </div>
          <Property label="规范摘要">{preview.canonicalDigest}</Property>
          <Property label="变更页数">{`${preview.pageDiffs.length} 页（去重 ${preview.deduplicatedCount} 格）`}</Property>
          <ul className="ds-list" aria-label="规范页序差异">
            {preview.pageDiffs.map((pd) => (
              <li key={pd.pageKey}>
                <span>页 ({pd.pageKey})</span>
                <span>
                  {pd.changedCount} 格
                  {pd.deduplicatedCount > 0 ? ` · 去重 ${pd.deduplicatedCount}` : ''}
                </span>
              </li>
            ))}
          </ul>
          {preview.conflicts.length > 0 && (
            <ul className="ds-alerts" role="alert">
              {preview.conflicts.map((c, i) => (
                <li key={`${c.kind}-${i}`}>
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>{c.message}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="ds-meta">尚无待应用预览，点击上方按钮生成跨分区候选。</p>
      )}

      {riverbend && (
        <div className="ds-protected">
          <div>
            <ShieldCheck size={14} aria-hidden="true" /> 保留对象零改动守卫
          </div>
          <p className="ds-meta">
            手工树 ({PROTECTED_TREE_COORD.join(',')}) · 商铺库存 ({SHOP_INVENTORY_COORD.join(',')})
            · 修改橱窗 ({SHOP_MODIFIED_WINDOW_COORD.join(',')}) · 锁定煤气灯 (
            {LOCKED_LAMP_NORTH_COORD.join(',')})
          </p>
        </div>
      )}
    </Foldout>
  );
}
