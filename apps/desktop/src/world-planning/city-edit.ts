import { useMemo, useState } from 'react';
import {
  bridgeAxis,
  isCityPlan,
  newCityPlan,
  defaultCityZone,
  type PlanDocument,
  type PlanPreview,
  type GridPoint,
  type CityPlan,
  type JointBox,
  type CityStreet,
  type CityBuilding,
} from '@owf/client';
import { playerChange } from './joint-edit';
import { toggleSource, visibleLayers, type OptionalSource, type Stage } from './city-workflow';
export const modes = { auto: '全自动', semi: '半自动', manual: '手绘' };
export const styles = {
  grid: '方格街区（旧布局）',
  waterfront: '滨水街区',
  hillside: '依山街区',
  oldtown: '老城街巷',
};
export const paving = { town: '城镇铺装', stone: '石头', brick: '红砖', gravel: '砂砾' };
export const layers = { streets: '道路', lots: '地块', buildings: '建筑', entrances: '入口' };
export type CityLayers = Record<keyof typeof layers, boolean>;
export interface CityFocus {
  road?: string;
  object?: string;
  door?: string;
  journey?: string;
  place?: string;
  lot?: string;
  at?: GridPoint;
}
export type Sketch = { points: GridPoint[]; id?: number; width: number; bridge?: boolean };
export interface CityMapState {
  labels: boolean;
  show: CityLayers;
  focus: CityFocus;
  sketch?: Sketch;
  streets: CityStreet[];
  pending: boolean;
  retained: Set<string>;
  protected?: JointBox[];
  select: (focus: CityFocus) => void;
  add: (p: GridPoint) => void;
}
export function issueForCity(plan: CityPlan) {
  if (!plan.zones.length) return '选择至少一个已启用的城镇预留区。';
  if (plan.mode !== 'auto' && !plan.streets.length) return '请先画一条要保留的道路。';
  if (plan.streets.some((r) => r.bridge && !bridgeAxis(r.points)))
    return '桥梁需要两个沿东西或南北方向对齐的端点，请重画。';
  if (!isCityPlan(plan)) return '请检查分区、路线、商铺数量和参数。';
}
export function stepPoint(sketch: Sketch, p: GridPoint): Sketch {
  const last = sketch.points.at(-1);
  if (
    sketch.points.length >= (sketch.bridge ? 2 : 64) ||
    (last && p[0] === last[0] && p[1] === last[1])
  )
    return sketch;
  return { ...sketch, points: [...sketch.points, p] };
}
export function finishStreet(plan: CityPlan, sketch: Sketch): CityPlan {
  if (sketch.points.length < 2) return plan;
  let id = sketch.id ?? 1;
  if (sketch.id === undefined) while (plan.streets.some((s) => s.id === id)) id++;
  const street = {
    id,
    points: sketch.points,
    width: sketch.width,
    ...(sketch.bridge ? { bridge: true } : {}),
  };
  return {
    ...plan,
    streets:
      sketch.id === undefined
        ? [...plan.streets, street]
        : plan.streets.map((s) => (s.id === id ? street : s)),
  };
}
export function toggleLot(plan: CityPlan, lot: string): CityPlan {
  if (plan.pins?.some((p) => p.lotId === lot)) throw Error('这栋商铺已保留，请先解除保留。');
  const omitted = plan.omit ?? [];
  return {
    ...plan,
    omit: omitted.includes(lot) ? omitted.filter((id) => id !== lot) : [...omitted, lot],
  };
}
export function pinBuilding(plan: CityPlan, building: CityBuilding): CityPlan {
  const { lotId, assetId, version, origin, rotation } = building;
  const pins = plan.pins ?? [];
  if (pins.some((p) => p.lotId === lotId)) return plan;
  return { ...plan, pins: [...pins, { lotId, assetId, version, origin, rotation }] };
}
export function unpin(plan: CityPlan, id: string): CityPlan {
  return { ...plan, pins: plan.pins?.filter((p) => p.lotId !== id) ?? [] };
}
export function useCity(
  doc: PlanDocument,
  preview: PlanPreview | undefined,
  commit: (doc: PlanDocument, id?: number) => void,
  selection: number | undefined,
  onPreview: (doc: PlanDocument) => Promise<PlanPreview>,
) {
  const [workflow, setWorkflow] = useState(false);
  const [stage, setStage] = useState<Stage>('network');
  const [trial, setTrial] = useState<{
    doc: PlanDocument;
    plan: CityPlan;
    preview?: PlanPreview;
    error?: string;
  }>();
  const [testing, setTesting] = useState(false);
  const [detached, setDetached] = useState<{ doc: PlanDocument; assets: CityPlan['assets'] }>();
  const [pending, setPending] = useState<CityPlan>();
  const [sketch, setSketch] = useState<Sketch>();
  const [reading, setReading] = useState(false);
  const [show, setShow] = useState<CityLayers>({
    streets: true,
    lots: true,
    buildings: true,
    entrances: true,
  });
  const [focus, setFocus] = useState<CityFocus>({});
  const [labels, setLabels] = useState(true);
  const base = useMemo(() => doc.city ?? newCityPlan(doc.regions), [doc]);
  const plan = pending ?? base;
  const activeTrial = trial?.doc === doc && trial.plan === plan ? trial : undefined;
  const display = activeTrial?.preview ?? preview;
  const available = detached?.doc === doc ? detached.assets : [];
  function change(next: CityPlan) {
    // Keep the last reviewed branch while a player edits the X and Z fields
    // separately. A new input invalidates its display, not its provenance.
    const validTrial =
      trial?.doc === doc && trial.preview?.city?.valid && trial.preview.city.joint?.selected
        ? trial
        : undefined;
    setPending(
      playerChange(
        plan,
        next,
        validTrial?.preview?.city?.joint ?? preview?.city?.joint,
        validTrial?.plan ?? base,
      ),
    );
  }
  function toggle(source: OptionalSource) {
    const next = toggleSource(plan, source, available);
    if (source === 'assets' && plan.assets.length) setDetached({ doc, assets: plan.assets });
    change(next);
    setFocus({});
  }
  async function test(input?: CityPlan) {
    const proposed = input ? playerChange(plan, input) : plan;
    if (issueForCity(proposed) || testing) return;
    if (input || (!doc.city && !pending)) setPending(proposed);
    setTrial(undefined);
    setTesting(true);
    try {
      const data = await onPreview({ ...doc, city: proposed });
      setTrial({ doc, plan: proposed, preview: data });
    } catch (reason) {
      setTrial({
        doc,
        plan: proposed,
        error: reason instanceof Error ? reason.message : String(reason),
      });
    } finally {
      setTesting(false);
    }
  }
  function showStage() {
    setShow(visibleLayers(stage));
    setLabels(['shops', 'entry', 'assets'].includes(stage));
    setWorkflow(false);
    setFocus({});
  }
  function discard() {
    setTrial(undefined);
    setDetached(undefined);
    setPending(undefined);
    setSketch(undefined);
    setFocus({});
  }
  function apply(next: CityPlan) {
    if (issueForCity(next)) return;
    if (next.joint) {
      if (next !== activeTrial?.plan) {
        void test(next);
        return;
      }
      const result = activeTrial.preview?.city;
      if (
        !result?.valid ||
        !result.joint?.selected ||
        result.joint.approvals.length ||
        activeTrial.preview?.nature?.conflicts.length
      )
        return;
    }
    setTrial(undefined);
    setPending(undefined);
    setDetached(undefined);
    commit({ ...doc, city: next }, selection ?? next.zones[0]?.regionId);
  }
  function remove() {
    const next = { ...doc };
    delete next.city;
    discard();
    commit(next, selection);
  }
  function begin(street?: CityStreet) {
    setWorkflow(false);
    setFocus({});
    setShow((s) => ({ ...s, streets: true }));
    setSketch({
      points: [],
      width: street?.width ?? plan.width,
      id: street?.id,
      bridge: street?.bridge,
    });
  }
  function back() {
    setSketch((s) => s && { ...s, points: s.points.slice(0, -1) });
  }
  function finish() {
    if (!sketch || sketch.points.length < 2) return;
    change(finishStreet(plan, sketch));
    setSketch(undefined);
  }
  function register(regionId: number) {
    if (doc.city) change({ ...doc.city, zones: [...doc.city.zones, defaultCityZone(regionId)] });
  }
  const map: CityMapState = {
    labels,
    protected: plan.joint?.protected,
    retained: new Set(plan.pins?.map((p) => p.lotId)),
    show,
    focus,
    select: setFocus,
    sketch,
    streets: plan.streets,
    pending: !!pending,
    add: (p) => setSketch((s) => s && stepPoint(s, p)),
  };
  return {
    workflow,
    setWorkflow,
    stage,
    setStage,
    toggle,
    available,
    showStage,
    test,
    testing,
    display,
    trial: activeTrial,
    plan,
    pending,
    change,
    apply,
    remove,
    discard,
    issue: issueForCity(plan),
    map,
    setShow,
    setLabels,
    begin,
    back,
    finish,
    cancel: () => setSketch(undefined),
    reading,
    setReading,
    register,
    selected: display?.city?.lots.find((lot) => lot.id === focus.lot),
  };
}
export type CityEditor = ReturnType<typeof useCity>;
