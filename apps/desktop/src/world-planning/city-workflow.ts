import type { CityPlan, CityPreview } from '@owf/client';
import type { CityLayers } from './city-edit';
export const stages = {
  zones: '城镇分区',
  routes: '手绘主路',
  automatic: '自动补路',
  network: '生成路网',
  lots: '划分地块',
  assets: '商铺素材',
  shops: '摆放商铺',
  entry: '核对入口',
};
export type Stage = keyof typeof stages;
export type OptionalSource = 'automatic' | 'assets';
export function visibleLayers(stage: Stage): CityLayers {
  const streets = stage !== 'zones';
  const lots = ['lots', 'assets', 'shops', 'entry'].includes(stage);
  const buildings = ['assets', 'shops', 'entry'].includes(stage);
  return { streets, lots, buildings, entrances: stage === 'entry' };
}
export function toggleSource(plan: CityPlan, source: OptionalSource, assets: CityPlan['assets']) {
  if (source === 'automatic') {
    if (!plan.streets.length) throw Error('没有手绘路线，不能关闭自动铺路。请返回地图画主路。');
    return { ...plan, mode: plan.mode === 'manual' ? ('semi' as const) : ('manual' as const) };
  }
  if (plan.joint?.assets?.length || plan.joint?.program.some((r) => r.assetId))
    throw Error('已有建筑绑定此版本，请在联合选址里先恢复白模。');
  if (plan.pins?.length) throw Error('仍有保留的商铺，请先取消保留。');
  if (!plan.assets.length && !assets.length) throw Error('请在右侧的「临街商铺」中绑定一个版本。');
  return { ...plan, assets: plan.assets.length ? [] : assets };
}
export function stageDetail(plan: CityPlan, map: CityPreview | undefined): Record<Stage, string> {
  const count = (n: number | undefined, unit: string) =>
    n === undefined ? '等待试算' : n + ' ' + unit;
  return {
    zones: plan.zones.length + ' 个分区',
    routes: plan.streets.length + ' 条锁定路线',
    automatic:
      plan.mode === 'manual' ? '已跳过' : plan.mode === 'semi' ? '补齐主路周围' : '自动铺设',
    network: map?.streets.some((s) => s.tier)
      ? map.streets.length +
        ' 条路 · ' +
        new Set(map.streets.map((s) => s.tier).filter(Boolean)).size +
        ' 类'
      : count(map?.streets.length, '条路'),
    lots: count(map?.lots.length, '块地'),
    assets: plan.assets.length + ' 个版本',
    shops: map?.places?.length
      ? map.buildings.length + ' 栋 · ' + map.places.length + ' 处设施'
      : count(map?.buildings.length, '间店'),
    entry: map?.joint
      ? map.joint.objects.reduce(
          (n, o) => n + o.doors.filter((d) => !d.reserved && d.path.length).length,
          0,
        ) + ' 处已接门位'
      : count(map?.buildings.filter((b) => b.path.length > 0).length, '条接路'),
  };
}
