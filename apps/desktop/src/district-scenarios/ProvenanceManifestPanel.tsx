import { Foldout } from '@owf/ui';
import {
  REAL_CLIENT_CHECKLIST,
  RIVERBEND_PROVENANCE,
} from '../../../../packages/client/src/district-scenarios';

export function ProvenanceManifestPanel() {
  return (
    <Foldout label="来源清单与实机客户端验收记录">
      <ul className="ds-list">
        {RIVERBEND_PROVENANCE.map((item) => (
          <li key={item.id} className="ds-block">
            <strong>
              {item.role}（{item.license}）
            </strong>
            <div className="ds-meta">{item.source}</div>
          </li>
        ))}
      </ul>
      <div className="ds-subhead">真实客户端测试记录（禁止以模拟替代实走证明）</div>
      <ul className="ds-list">
        {REAL_CLIENT_CHECKLIST.map((item) => (
          <li key={item.id} className="ds-block">
            <div className="ds-row-between">
              <strong>[{item.platform === 'java' ? 'Java' : '基岩'}]</strong>
              <span className="ds-badge-unverified">未实机验证</span>
            </div>
            <div className="ds-meta">{item.check}</div>
          </li>
        ))}
      </ul>
    </Foldout>
  );
}
