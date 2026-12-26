import { pos, type Snapshot } from '../../../../packages/client/src/extraction';
import type { EntityReport } from '../../../../packages/client/src/extraction/entity-policy';
import { java112World } from '../../../../packages/client/src/world-browser/java-legacy';
import { extractionModes } from '../../../../packages/client/src/world-browser/extraction';

export const modeHint = {
  lossless: '保留可安全迁移的方块实体及其内容。',
  building: '保留可迁移的外观，去除容器库存等内容。',
  training: '仅保留方块与状态，不带实体内容。仅手动导出，不入库、不启动训练。',
};

export function legacyCopyHint(src: Snapshot) {
  const version = java112World(src);
  return version
    ? `Java ${version} → 1.20.1 独立副本。旧方块实体和歧义方块仅供观察，含受阻格不能保存。`
    : undefined;
}

export function EntityDetails({ src, report }: { src: Snapshot; report: EntityReport }) {
  if (!src.mode) return null;
  const types = new Map(report.types);
  const { restricted, stripped, retained } = report;
  const count = restricted.length + stripped.length;
  const summary = (
    <span data-restricted={restricted.length} data-stripped={stripped.length}>
      {java112World(src) ? '旧版复核' : extractionModes[src.mode]} · 实体 {retained} · 简化{' '}
      {stripped.length} · 受阻 {restricted.length}
    </span>
  );
  if (!count) return summary;
  const notes = [...restricted, ...stripped];
  return (
    <details className="entity-details">
      <summary className="smart-warning">{summary}</summary>
      {notes.slice(0, 32).map(([slot, reason], index) => (
        <div key={index}>
          {index < restricted.length ? '受阻' : '简化'} · {pos(slot, src.size, src.min).join(', ')}{' '}
          · {types.get(slot) ?? '方块'} · {reason}
        </div>
      ))}
      {count > 32 && <div>仅列前 32 项，请缩小范围查看其他位置。</div>}
    </details>
  );
}
