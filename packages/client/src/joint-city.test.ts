import Ajv2020 from 'ajv/dist/2020';
import { describe, expect, it } from 'vitest';
import schema from '../../../contracts/world-plan.schema.json';
import sample from '../../../contracts/world-joint.example.json';
import {
  cityExample,
  isCityPlan,
  isWorldPlan,
  jointProgram,
  type PlanDocument,
} from './world-plan';
import { replacementExample } from './city-replacement-sample';
const schemaValid = new Ajv2020().compile(schema);
function input() {
  const doc: unknown = structuredClone(sample);
  if (!isWorldPlan(doc)) throw Error('联合城镇样本损坏');
  const { asset, meta } = replacementExample('split');
  doc.city!.assets = [asset];
  const s = doc.city!.joint!;
  s.assets = [meta];
  Object.assign(s.program[0]!, { assetId: asset.id, version: asset.version });
  return doc;
}
describe('联合规划契约与旧草稿兼容', () => {
  it('继承原始城市并允许独立的空库、双门与锁定元数据', () => {
    expect(sample.city.joint).toEqual(jointProgram(1, 'waterfront'));
    for (const d of [cityExample(), sample, input()]) {
      expect(schemaValid(d), JSON.stringify(schemaValid.errors)).toBe(true);
      expect(isWorldPlan(d)).toBe(true);
      expect(isCityPlan(d.city)).toBe(true);
    }
    const d = input();
    const s = d.city!.joint!;
    s.selected = { strategy: 'terrace', digest: 'a'.repeat(64) };
    s.protected = [
      [
        [-64, 64, -64],
        [63, 100, 63],
      ],
    ];
    Object.assign(s.program[1]!, { locked: true, anchor: [-4, 5] });
    expect(isWorldPlan(d) && schemaValid(d)).toBe(true);
  });
  it('只对独立货运通道接受侧向和门号要求', () => {
    const d = input();
    const r = d.city!.joint!.relations![0]!;
    Object.assign(r, { side: '+X', entranceId: 'stock' });
    expect(isWorldPlan(d)).toBe(false);
    expect(schemaValid(d)).toBe(false);
    r.kind = 'freightOutside';
    expect(isWorldPlan(d)).toBe(true);
    expect(schemaValid(d)).toBe(true);
  });
  it('拒绝无效编号、未知版本、跨边界、无支撑入口和错误版本绑定', () => {
    for (const change of [
      (d: PlanDocument) => d.city!.joint!.program.push({ ...d.city!.joint!.program[0]! }),
      (d: PlanDocument) => Object.assign(d.city!.joint!, { version: 2 }),
      (d: PlanDocument) => Object.assign(d.city!.joint!.program[0]!, { anchor: [64, -1] }),
      (d: PlanDocument) => Object.assign(d.city!.joint!.program[0]!, { locked: true }),
      (d: PlanDocument) =>
        Object.assign(d.city!.joint!.assets![0]!.entrances[0]!, { local: [0, 4, 0] }),
      (d: PlanDocument) => Object.assign(d.city!.joint!.assets![0]!, { version: 2 }),
      (d: PlanDocument) =>
        Object.assign(d.city!.joint!.relations![0]!, { objectId: 'does-not-exist' }),
      (d: PlanDocument) =>
        Object.assign(d.city!.joint!, {
          protected: [
            [
              [2, 3, 3],
              [0, 4, 4],
            ],
          ],
        }),
      (d: PlanDocument) =>
        Object.assign(d.city!.joint!, { selected: { strategy: 'split', digest: 'bad' } }),
    ]) {
      const doc = input();
      change(doc);
      expect(isWorldPlan(doc)).toBe(false);
    }
  });
});
