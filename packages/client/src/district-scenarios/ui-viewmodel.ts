// Headless presentation view-model for P1-20 district panels.
import type { DistrictPreview } from './types';

export function formatPreviewStatus(preview: DistrictPreview): string {
  if (!preview.ok) {
    return `已拒绝（零写入）· ${preview.conflicts.length} 处冲突`;
  }
  const confirmTag = preview.confirmed ? '已确认待提交' : '待用户确认';
  return `${confirmTag} · ${preview.writes.length} 格 / ${preview.pageDiffs.length} 页 · 去重 ${preview.deduplicatedCount} 格`;
}
