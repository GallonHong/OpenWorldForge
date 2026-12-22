import type { PlacementStats } from '@owf/client';

/**
 * Read-only plain-text preview for migrated / protected / unsupported block entities.
 * Never renders untrusted HTML or executes text component actions.
 */
export function EntityDetails({ placement }: { placement: PlacementStats }) {
  const migrated = placement.entity_migrated ?? 0;
  const protectedCount = placement.entity_protected ?? 0;
  const unsupported = placement.entity_unsupported ?? 0;
  const previews = placement.entity_previews ?? [];

  if (!migrated && !protectedCount && !unsupported && !previews.length) {
    return null;
  }

  return (
    <div className="entity-details" role="region" aria-label="方块实体迁移详情">
      <div className="entity-counts">
        <span>实体可迁移 {migrated}</span>
        {protectedCount > 0 && <span className="conflict">受保护 {protectedCount}</span>}
        {unsupported > 0 && <span className="entity-warn">不支持 {unsupported}</span>}
      </div>
      {previews.length > 0 && (
        <details className="asset-issues">
          <summary>只读实体预览（{previews.length} 项）</summary>
          <ul>
            {previews.map((item, idx) => (
              <li key={idx}>
                <strong>{item.summary.id}</strong>
                {item.summary.custom_name ? ` 「${item.summary.custom_name}」` : ''} · 源{' '}
                {item.source_local.join(',')} → 目标 {item.target_world.join(',')}
                {item.summary.sign_lines && item.summary.sign_lines.length > 0 && (
                  <div className="entity-text">正面：{item.summary.sign_lines.join(' / ')}</div>
                )}
                {item.summary.back_sign_lines && item.summary.back_sign_lines.length > 0 && (
                  <div className="entity-text">
                    背面：{item.summary.back_sign_lines.join(' / ')}
                  </div>
                )}
                {item.summary.items && item.summary.items.length > 0 && (
                  <div className="entity-text">
                    物品：
                    {item.summary.items
                      .map(
                        (it) => `#${it.slot} ${it.id}×${it.count}${it.name ? `(${it.name})` : ''}`,
                      )
                      .join('，')}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
