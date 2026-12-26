import { Foldout, Property } from '@owf/ui';
import type { ProfileInspectionResult } from '../../../../packages/client/src/bridge-inspector';

export interface CrossProfileInspectorProps {
  profile: ProfileInspectionResult;
}

export function CrossProfileInspector({ profile }: CrossProfileInspectorProps) {
  return (
    <Foldout label="剖面、廊顶与桥下净空（只读）">
      <Property label="桥面连续性">
        {profile.deckContinuous ? '连续' : `缺口 ${profile.deckGaps.length} 格`}
      </Property>
      <Property label="高架廊道内部">
        {profile.walkwayInteriorStatus === 'unknown'
          ? '未知（缺少内部证据，不能仅凭廊顶推定可通行）'
          : profile.walkwayInteriorStatus === 'observed_open'
            ? '观测到开放净空'
            : '观测到实心阻挡'}
      </Property>
      <Property label="水体采样">{`${profile.waterCount} 格（未知列 ${profile.unknownWaterColumns}）`}</Property>
      <Property label="最小桥下净空">
        {profile.minAirClearance === null ? '未知' : `${profile.minAirClearance} 格`}
      </Property>
      <Property label="游戏内通行">未实机验证（须独立客户端实测）</Property>
      <p className="bi-meta">
        注：塔桥对比遵循 Arnis 分平台规则（Java 建筑条目 Y=−22 / 偏移 −8,+4；基岩 3DMR 122 Y=−17 /
        偏移 −8,+6），禁止将廊顶表层误判为可通行通道。
      </p>
    </Foldout>
  );
}
