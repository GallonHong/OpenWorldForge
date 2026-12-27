import type { StreetReport } from '../../../../../packages/client/src/district';

export function JointNote({ street }: { street?: StreetReport }) {
  if (!street?.joint) return null;
  return (
    <div role="status" className="terrain-hint" aria-label="山路联动预览">
      <strong>山体与街道 {street.id} 一起核对</strong>
      {street.span && (
        <p>
          桥面 Y {street.span.deck} · 原水面 Y {street.span.water} · 桥下保留{' '}
          {street.span.clearance} 格净空
        </p>
      )}
      <p>
        调坡 {street.joint.regraded} 格 · 新路线 {street.joint.rerouted} 格 · 接驳{' '}
        {street.connectors} 格
      </p>
      {street.access?.map((a) => (
        <p key={a.group}>
          组 {a.group} · {a.note} · {a.at.join(' / ')}
        </p>
      ))}
      {street.shops.map((s) => (
        <p key={s.group}>
          组 {s.group} ·{' '}
          {s.locked
            ? '锁定原址'
            : s.previous && s.previous.join() !== s.door.join()
              ? s.previous.join(' / ') + ' → ' + s.door.join(' / ')
              : '保留原址'}
        </p>
      ))}
      <p>应用或撤销时山体、道路与门前设施一起变化。取消会保留原方案。</p>
    </div>
  );
}
