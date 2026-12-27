import {
  isWorldPlan,
  builtInName,
  previewWorldPlan,
  worldPlanRuns,
  type CityZone,
  type GridPoint,
  type PlanDocument,
  type PlanPreview,
} from '@owf/client';
import { PlanFrames, planCamera } from './plan-frames';
import { reviseJoint, reviewSummary, type JointArgs } from './plan-joint';
import { localChange, refreshJoint } from '../joint-edit';
import { toggleLot } from '../city-edit';
import { inspectPlaces, placeIndex, type PlaceQuery } from './plan-places';
import { inspectRoutes, type RouteQuery } from './plan-routes';
import type { PlanPanel } from './PlanMcp';
import { audit, blockDifference, context, fingerprint, mapDigest, type Runs } from './plan-audit';

type Args = Partial<
  Pick<CityZone, 'style' | 'spacing' | 'depth' | 'lotWidth' | 'regionId' | 'paving' | 'landmarks'>
> &
  JointArgs &
  PlaceQuery &
  RouteQuery & {
    batchId?: string;
    revision?: number;
    previewId?: string;
    opId?: string;
    streetId?: number;
    assetId?: string;
    version?: number;
    action?: 'skip' | 'retry';
    points?: GridPoint[];
    width?: number;
    height?: number;
    waterLevel?: number;
    density?: number;
  };
type Candidate = {
  id: string;
  doc: PlanDocument;
  map: PlanPreview;
  valid: boolean;
  base: PlanDocument;
  changes: string[];
  digest: string;
  revision: number;
  runs?: Runs;
};
type Reply = Record<string, unknown>;
type Engine = { map: typeof previewWorldPlan; runs: typeof worldPlanRuns };

function revise(name: string, args: Args, base: PlanDocument, map: PlanPreview, selected?: number) {
  if (name === 'plan_preview') return base;
  const next = structuredClone(base);
  const { city } = next;
  if (selected !== undefined && name !== 'plan_lot' && selected !== args.regionId)
    throw Error('仅可调整本次授权的分区，不能改动全局主线');
  if (['plan_adjust', 'plan_relation', 'plan_choose'].includes(name))
    reviseJoint(name, args, next, map, selected);
  else if (name === 'plan_lot') {
    const lot = map.city?.lots.find((l) => l.id === args.lotId);
    const omit = new Set(city?.omit);
    if (
      !city ||
      !args.lotId ||
      !args.action ||
      (!lot && !(args.action === 'retry' && omit.has(args.lotId)))
    )
      throw Error('请用 plan_inspect 查询本次规划的地块');
    if (map.city?.joint?.objects.some((o) => o.lotId === args.lotId && o.locked))
      throw Error('该建筑已锁定');
    if (map.city?.joint?.objects.some((o) => o.lotId === args.lotId))
      throw Error('联合建筑请通过 plan_adjust 的 state 切换，拆除后仍须检查室外通路');
    if (city.pins?.some((pin) => pin.lotId === args.lotId))
      throw Error('该建筑已锁定，请先在面板解除保留');
    if (lot && next.nature?.locks.includes(lot.regionId)) throw Error('该地块所属分区已锁定');
    if (selected !== undefined && lot?.regionId !== selected) throw Error('地块不属于授权分区');
    if (args.action === 'skip') {
      if (omit.has(args.lotId)) throw Error('该地块已跳过');
    } else if (!omit.has(args.lotId)) throw Error('该地块未被跳过');
    next.city = toggleLot(city, args.lotId);
    if (!next.city.omit?.length && !base.city?.omit) delete next.city.omit;
  } else if (name === 'plan_style') {
    const zone = city?.zones.find((z) => z.regionId === args.regionId);
    if (zone && next.nature?.locks.includes(zone.regionId)) throw Error('该分区已锁定');
    if (!zone || !args.style) throw Error('请在已配置街区的分区中指定风格');
    for (const key of ['style', 'spacing', 'depth', 'lotWidth', 'paving', 'landmarks'] as const) {
      if (args[key] !== undefined) Object.assign(zone, { [key]: args[key] });
    }
  } else if (name === 'plan_mainline') {
    if (!city || !args.points || args.streetId === undefined || !args.width)
      throw Error('请先在面板中启用街区，再指定主线');
    const street = { id: args.streetId, points: structuredClone(args.points), width: args.width };
    const at = city.streets.findIndex((r) => r.id === street.id);
    if (at === -1) city.streets.push(street);
    else {
      const existing = city.streets[at]!;
      if (existing.bridge) throw Error('已有桥梁请在手绘路线面板调整');
      city.streets[at] = { ...existing, ...street };
    }
    if (city.mode === 'auto') city.mode = 'semi';
  } else if (name === 'plan_landscape') {
    const region = next.regions.find((r) => r.id === args.regionId && r.enabled);
    if (!region) throw Error('只能调整已启用区域');
    if (next.nature?.locks.includes(region.id)) throw Error('该区域已锁定');
    const given = ['height', 'density', 'depth', 'waterLevel'].filter((k) =>
      Object.hasOwn(args, k),
    );
    if (region.kind === 'mountain' && given.length === 1 && args.height !== undefined)
      region.height = args.height;
    else if (region.kind === 'forest' && given.length === 1 && args.density !== undefined)
      region.density = args.density;
    else if (
      region.kind === 'lake' &&
      given.length &&
      given.every((k) => k === 'waterLevel' || k === 'depth')
    ) {
      region.level = args.waterLevel ?? region.level;
      region.depth = args.depth ?? region.depth;
    } else throw Error('山地使用 height，森林使用 density，湖泊使用 depth 或 waterLevel');
  } else throw Error('未开放该规划工具');
  if (name !== 'plan_choose' && next.city?.joint && JSON.stringify(next) !== JSON.stringify(base)) {
    next.city =
      name === 'plan_adjust' && base.city
        ? localChange(base.city, next.city, map.city?.joint)
        : refreshJoint(next.city);
    if (name === 'plan_adjust' && !next.city.joint?.local)
      throw Error('找不到已通过复核的原始方案，不能进行局部调整');
  }
  if (!isWorldPlan(next)) throw Error('规划参数超限或引用无效');
  return next;
}

function failure(code: string, message: string) {
  return { error: { code, message } };
}

// One grant belongs to one mounted independent draft. The panel's own immutable
// document identities and history are authoritative, including manual undo/redo.
export class PlanningSession {
  readonly batchId = crypto.randomUUID();
  private candidate?: Candidate;
  private undoable?: { after: PlanDocument; before: PlanDocument };
  private revision = 0;
  private pinned: PlanDocument;
  private selection?: number;
  private busy = false;
  private closed = false;
  private frames = new PlanFrames();
  private packs?: PlanPanel['packs'];
  private pendingCount = 0;
  private textOnly = false;
  private opened = false;
  private lastEdit?: { signature: string; candidate: Candidate; reply: Reply };
  private requestKeys = new Map<string, string>();
  private receipts = new Map<string, { request: string; reply: Reply }>();
  constructor(
    private readonly panel: () => PlanPanel,
    readonly write: boolean,
    private readonly notify: (text: string) => void,
    private readonly engine: Engine = { map: previewWorldPlan, runs: worldPlanRuns },
    private readonly selected?: number,
  ) {
    this.packs = panel().packs;
    this.frames.setPacks(this.packs);
    this.pinned = panel().doc;
    this.selection = panel().selection;
  }
  close() {
    this.closed = true;
    this.candidate = undefined;
    this.undoable = undefined;
    this.receipts.clear();
    this.requestKeys.clear();
    this.frames.setPacks();
    this.packs = undefined;
    this.lastEdit = undefined;
    this.frames.clear();
  }
  sync() {
    const { doc, selection, disabled, packs } = this.panel();
    if (this.packs !== packs) {
      this.packs = packs;
      this.frames.setPacks(packs);
      this.opened = false;
    }
    if (doc !== this.pinned || selection !== this.selection || (disabled && this.candidate)) {
      this.pinned = doc;
      this.selection = selection;
      this.candidate = undefined;
      this.undoable = undefined;
      this.revision++;
      this.pendingCount = 0;
      this.lastEdit = undefined;
      this.opened = false;
      this.frames.clear();
    }
  }
  private status() {
    return {
      batchId: this.batchId,
      revision: this.revision,
      previewId: this.candidate?.id,
      canUndo: !!this.undoable,
      canApply: this.write && !!this.candidate?.valid && !!this.candidate.changes.length,
    };
  }

  call = async (name: string, args: Args, signal: AbortSignal): Promise<Reply> => {
    if (this.closed || signal.aborted) return failure('REVOKED', '授权已失效');
    this.sync();
    const panel = this.panel();
    if (name === 'plan_context') {
      if (args.textOnly !== undefined) this.textOnly = args.textOnly;
      const ready = !!panel.preview && !panel.disabled && !this.busy;
      let surface: Runs | undefined;
      if (ready && !this.opened && !this.candidate && this.packs?.length) {
        const revision = this.revision,
          packs = this.packs;
        this.busy = true;
        try {
          surface = await this.engine.runs(panel.doc);
          await this.frames.prepare(surface, signal);
        } catch {
          surface = undefined;
        } finally {
          this.busy = false;
        }
        this.sync();
        if (this.closed || signal.aborted) return failure('REVOKED', '授权已失效');
        if (this.revision !== revision || this.panel().disabled || this.packs !== packs)
          return failure('STALE_REVISION', '取景期间草稿或资源包已更改');
      }
      const overview =
        ready && !this.opened && !this.candidate
          ? this.frames.capture(
              this.status(),
              panel.preview!,
              planCamera({}, panel.preview!),
              'start',
              this.textOnly,
              surface,
              this.selected,
            )
          : {};
      if (ready) this.opened = true;
      return {
        ...overview,
        ...this.status(),
        ...context(panel.doc),
        selection: panel.selection,
        permission: this.write ? 'draft' : 'preview',
        parameterScope: this.selected ?? 'whole',
        worldWrite: false,
        ready: !!panel.preview && !panel.disabled && !this.busy,
        joint: reviewSummary(panel.preview?.city?.joint),
        frameId: this.frames.frameId,
        next: '先用 plan_observe 取景、plan_locate 反查，按本帧编号提出关系或调整。查 plan_inspect 或请求预览。渔港和山城的生活设施需 landmarks:true，plan_places 可查选址，plan_routes 可查坡差。应用必须带最新 previewId，工具不会保存或写入地图。',
      };
    }
    if (args.batchId !== this.batchId)
      return failure('STALE_BATCH', '授权已更换，请先调用 plan_context');
    if (this.selected !== undefined && this.selected !== panel.selection)
      return failure('STALE_REVISION', '选区已变化');
    if (this.busy || (panel.disabled && name !== 'plan_inspect'))
      return failure('BUSY', '规划正在编辑或计算，请稍后重试');
    const mutation = ['plan_apply', 'plan_cancel', 'plan_undo'].includes(name);
    const jointAction = ['plan_adjust', 'plan_relation', 'plan_choose'].includes(name);
    if ((mutation || jointAction) && !args.opId) return failure('INVALID_REQUEST', '缺少操作编号');
    const signature = JSON.stringify([name, args.revision, args.previewId]);
    const editKey = jointAction ? args.opId : args.requestId;
    const editSignature = JSON.stringify([
      name,
      Object.entries(args).sort(([a], [b]) => a.localeCompare(b)),
    ]);
    if (editKey) {
      if (this.receipts.has(editKey)) return failure('OP_CONFLICT', '操作编号已用于其他请求');
      const seen = this.requestKeys.get(editKey);
      if (seen && seen !== editSignature) return failure('OP_CONFLICT', '操作编号已用于其他请求');
      if (!seen && this.requestKeys.size >= 256)
        return failure('LIMIT', '预览请求已满，请重新授权');
      if (seen && this.lastEdit?.signature !== editSignature)
        return failure('STALE_PREVIEW', '该请求对应的候选已过期');
    }
    if (mutation && args.opId) {
      if (this.requestKeys.has(args.opId)) return failure('OP_CONFLICT', '操作编号已用于预览');
      const receipt = this.receipts.get(args.opId);
      if (receipt)
        return receipt.request === signature
          ? { ...receipt.reply, replayed: true }
          : failure('OP_CONFLICT', '操作编号已用于其他请求');
      if (this.receipts.size >= 256) return failure('LIMIT', '本次授权操作数已满，请重新授权');
    }
    if (args.revision !== this.revision)
      return failure('STALE_REVISION', '草稿或选择已变化，请重查并预览');
    const prior = this.candidate;
    if (
      prior &&
      this.lastEdit?.candidate === prior &&
      this.lastEdit.signature === editSignature &&
      (name !== 'plan_preview' || editKey)
    ) {
      return { ...this.lastEdit.reply, replayed: true, ...this.status() };
    }
    if (args.previewId !== undefined && prior?.id !== args.previewId)
      return failure('STALE_PREVIEW', '预览已替换、取消或过期');
    const binding = { batchId: this.batchId, revision: this.revision, previewId: args.previewId };
    const textOnly = args.textOnly ?? this.textOnly;
    if (mutation) {
      let preflight: Reply = {};
      if (name !== 'plan_cancel' && !this.write) return failure('READ_ONLY', '本次授权仅允许预览');
      if (name === 'plan_undo') {
        const item = this.undoable;
        if (!item || item.after !== panel.doc)
          return failure('NO_UNDO', '没有可撤销的本次授权操作');
        panel.undo();
        this.sync();
        if (this.panel().doc !== item.before)
          return failure('STALE_REVISION', '草稿历史已更改，请重新查询');
      } else {
        if (
          !prior ||
          !args.previewId ||
          prior.base !== panel.doc ||
          prior.revision !== this.revision
        )
          return failure('STALE_PREVIEW', '请重新预览');
        if (name === 'plan_apply') {
          if (!prior.valid || !prior.changes.length)
            return failure('BLOCKED', '存在未解决的风险或没有变更，不能应用');
          if (!this.frames.matching(binding, this.frames.frameId)) {
            preflight = this.frames.capture(
              binding,
              prior.map,
              planCamera({}, prior.map),
              'beforeApply',
              textOnly,
              prior.runs,
              this.selected,
            );
          }
          panel.commit(prior.doc, panel.selection);
          this.sync();
          if (this.panel().doc !== prior.doc)
            return failure('STALE_REVISION', '草稿未接受此预览，请重新查询');
          this.undoable = { after: prior.doc, before: prior.base };
        } else {
          this.candidate = undefined;
          this.frames.clear();
          this.lastEdit = undefined;
          this.pendingCount = 0;
        }
      }
      const reply = {
        ...preflight,
        ...this.status(),
        operation: name,
        opId: args.opId,
        worldWrites: 0,
        ...(name === 'plan_apply' ? { mapDigest: prior!.digest } : {}),
      };
      const { pngBase64: _image, ...receipt } = reply as Reply;
      this.receipts.set(args.opId!, { request: signature, reply: receipt });
      this.notify(
        name === 'plan_apply'
          ? '已应用到草稿，可撤销'
          : name === 'plan_undo'
            ? '已撤销上次规划应用'
            : '已取消候选',
      );
      return reply;
    }
    if (!panel.preview) return failure('NOT_READY', '当前草稿尚无有效地图预览');
    const ref = args.previewId ? prior : undefined;
    if (name === 'plan_locate') return { ...this.status(), ...this.frames.locate(binding, args) };
    if (name === 'plan_observe') {
      this.busy = true;
      try {
        const map = ref?.map ?? panel.preview,
          camera = planCamera(args, map);
        let runs = ref?.runs;
        const packs = this.packs;
        if (!runs && camera.view === 'top' && packs?.length) {
          try {
            runs = await this.engine.runs(ref?.doc ?? panel.doc);
          } catch {
            /* An invalid candidate may only have the semantic plan. */
          }
        }
        if (!runs && ['section', 'iso', 'walk'].includes(camera.view))
          runs = await this.engine.runs(ref?.doc ?? panel.doc);
        if (!['roads', 'trips', 'unreachable'].includes(camera.view))
          await this.frames.prepare(runs, signal);
        this.sync();
        if (this.closed || signal.aborted) return failure('REVOKED', '授权已失效');
        if (
          this.panel().disabled ||
          this.revision !== args.revision ||
          this.candidate !== prior ||
          this.packs !== packs
        )
          return failure('STALE_REVISION', '取景期间草稿已变化');
        return {
          ...this.status(),
          inspected: ref?.id ?? 'draft',
          joint: reviewSummary(map.city?.joint),
          ...this.frames.capture(binding, map, camera, 'manual', textOnly, runs, this.selected),
        };
      } catch (e) {
        return failure('CAPTURE_FAILED', String(e) + '。可用 top 查看规划概况。');
      } finally {
        this.busy = false;
      }
    }
    if (jointAction && name !== 'plan_choose') {
      const frame = this.frames.matching(binding, args.frameId);
      if (!frame) return failure('STALE_FRAME', '画面已变化或未提供当前帧，请重取');
      const target = frame.markers.find(
        (m) =>
          m.objectId === args.objectId &&
          m.regionId === args.regionId &&
          (!args.entranceId || m.entranceId === args.entranceId),
      );
      if (!target) return failure('NOT_VISIBLE', '该帧没有对应的对象或入口，请核对编号及用途');
      if (
        args.entranceId &&
        frame.markers.some(
          (m) => m !== target && m.pixel?.join() === target.pixel?.join() && m.entranceId,
        )
      )
        return failure('AMBIGUOUS', '入口重叠，请先取对应高度的 section 剖面');
    }
    if (name === 'plan_routes') {
      const city = (ref?.map ?? panel.preview).city;
      if (!city) return failure('NOT_READY', '请先在面板启用街区规划');
      return {
        ...this.status(),
        inspected: ref?.id ?? 'draft',
        cityValid: city.valid,
        ...inspectRoutes(city, args),
      };
    }
    if (name === 'plan_places') {
      const doc = (ref?.doc ?? panel.doc).city;
      const map = ref?.map ?? panel.preview;
      if (!doc || !map.city) return failure('NOT_READY', '请先在面板启用街区规划');
      if (args.regionId !== undefined && !doc.zones.some((z) => z.regionId === args.regionId))
        return failure('NOT_BOUND', '分区不存在');
      if (
        args.lotId &&
        !map.city.lots.some(
          (l) =>
            l.id === args.lotId && (args.regionId === undefined || l.regionId === args.regionId),
        )
      )
        return failure('NOT_BOUND', '地块不在所查询的范围');
      return {
        ...this.status(),
        inspected: ref?.id ?? 'draft',
        cityValid: map.city.valid,
        ...inspectPlaces(doc, map, map.city, args),
      };
    }
    if (name === 'plan_asset') {
      const asset = (ref?.doc ?? panel.doc).city?.assets.find(
        (a) => a.id === args.assetId && a.version === args.version,
      );
      const city = (ref?.map ?? panel.preview).city;
      if (!city) return failure('NOT_BOUND', '当前没有可查询的街区');
      const used = city.buildings.filter(
        (b) => b.assetId === args.assetId && b.version === args.version,
      );
      const builtin = used.length ? builtInName(used[0]!.assetId, used[0]!.version) : undefined;
      if (!asset && !builtin)
        return failure('NOT_BOUND', '仅可查询当前已绑定的素材或已生成的内置设施版本');
      const { byLot } = placeIndex(city);
      const lots = new Map(city.lots.map((l) => [l.id, l]));
      const offset = args.offset ?? 0,
        limit = args.limit ?? 12;
      return {
        ...this.status(),
        assetId: args.assetId,
        version: args.version,
        source: builtin ? 'builtin' : 'bound',
        builtin,
        size: asset?.size,
        entrance: asset?.entrance,
        placements: used.length,
        sites: used.slice(offset, offset + limit).map((b) => ({
          lotId: b.lotId,
          regionId: lots.get(b.lotId)?.regionId,
          places: byLot.get(b.lotId) ?? [],
          size: b.size,
          pathLength: b.path.length,
          origin: b.origin,
          entrance: b.entrance,
          rotation: b.rotation,
        })),
        nextOffset: offset + limit < used.length ? offset + limit : undefined,
        // No inferred per-asset cause: the compiler's reasons belong to a lot or to the city.
        lotFindings: city.lots
          .filter((l) => l.reason)
          .slice(0, limit)
          .map((l) => ({ id: l.id, reason: l.reason })),
        cityFindings: city.issues.slice(0, limit),
      };
    }
    if (name === 'plan_inspect') {
      const map = ref?.map ?? panel.preview;
      const digest = ref?.digest ?? (await mapDigest(map));
      this.sync();
      if (
        this.closed ||
        signal.aborted ||
        this.revision !== args.revision ||
        (ref && this.candidate !== ref)
      )
        return failure('STALE_REVISION', '检查期间规划已变化');
      return {
        ...this.status(),
        inspected: ref?.id ?? 'draft',
        mapDigest: digest,
        joint: reviewSummary(map.city?.joint),
        ...audit(map, args.offset, args.limit),
      };
    }
    this.busy = true;
    const check = () => {
      this.sync();
      if (this.closed || signal.aborted || this.panel().disabled || this.revision !== args.revision)
        throw Error('授权、选择或草稿已更改');
    };
    try {
      const base = panel.doc;
      const doc = revise(name, args, ref?.doc ?? base, ref?.map ?? panel.preview, this.selected);
      const changes = [...(ref?.changes ?? [])];
      const effective = JSON.stringify(ref?.doc ?? base) !== JSON.stringify(doc);
      if (effective) changes.push(name);
      if (changes.length > 32) return failure('LIMIT', '单个候选最多组合 32 次调整');
      let before: Runs | undefined;
      let blocked: string | undefined;
      try {
        before = await this.engine.runs(base);
      } catch (e) {
        blocked = String(e);
      }
      check();
      const map = await this.engine.map(doc);
      check();
      const diagnostics = audit(map);
      const digest = await mapDigest(map);
      check();
      let after: Runs | undefined;
      if (diagnostics.valid) {
        if (base === doc) after = before;
        else
          try {
            after = await this.engine.runs(doc);
          } catch (e) {
            blocked = String(e);
          }
      }
      check();
      const difference = before && after ? blockDifference(before, after) : undefined;
      const blocksDigest = after ? await fingerprint(after) : undefined;
      const activePacks = this.packs;
      await this.frames.prepare(after, signal);
      if (activePacks !== this.packs) return failure('STALE_REVISION', '资源包已变化，请重新取景');
      check();
      const changed = JSON.stringify(base) !== JSON.stringify(doc);
      const review = map.city?.joint;
      const valid =
        diagnostics.valid &&
        !!difference &&
        !blocked &&
        !review?.approvals.length &&
        (!doc.city?.joint || !!review?.selected);
      const camera = this.frames.camera;
      this.frames.clear();
      this.lastEdit = undefined;
      this.candidate = {
        id: crypto.randomUUID(),
        base,
        doc,
        map,
        valid,
        changes: changed ? changes : [],
        digest,
        revision: this.revision,
        runs: after,
      };
      this.notify(valid ? `已预览 · ${difference!.changed} 格变化` : '预览受阻，请查看诊断');
      if (effective && JSON.stringify(prior?.doc) !== JSON.stringify(doc)) this.pendingCount++;
      const previous = (ref?.map ?? panel.preview).city;
      const done =
        name === 'plan_mainline' ||
        name === 'plan_lot' ||
        jointAction ||
        (map.city?.buildings.length ?? 0) > (previous?.buildings.length ?? 0) ||
        (map.city?.streets.length ?? 0) > (previous?.streets.length ?? 0);
      const repeated = prior && JSON.stringify(prior.doc) === JSON.stringify(doc);
      const reason = repeated
        ? undefined
        : !valid
          ? 'conflict'
          : effective && done
            ? 'correction'
            : effective && this.pendingCount >= 3
              ? 'interval'
              : undefined;
      let snapshot: Reply = {};
      if (reason) {
        this.pendingCount = 0;
        const changedAt =
          review?.changes[0]?.at ?? review?.relations.find((r) => r.status === 'conflict')?.at;
        const use =
          camera ??
          planCamera(
            changedAt
              ? { centerX: changedAt[0], centerZ: changedAt[2], sliceY: changedAt[1], span: 48 }
              : {},
            map,
          );
        try {
          snapshot = this.frames.capture(
            this.status(),
            map,
            use,
            reason,
            textOnly,
            after,
            this.selected,
          );
        } catch {
          snapshot = {
            ...this.frames.capture(
              this.status(),
              map,
              planCamera({}, map),
              reason,
              textOnly,
              after,
              this.selected,
            ),
            viewWarning: '无法编译当前视角，已回退到俯视示意图。',
          };
        }
      }
      const response: Reply = {
        ...this.status(),
        ...snapshot,
        joint: reviewSummary(review),
        effective,
        ...diagnostics,
        valid,
        blocked,
        difference,
        blocksDigest,
        mapDigest: digest,
        proposal: context(doc),
        changes: this.candidate.changes,
        preserved: {
          lockedRegions: base.nature?.locks ?? [],
          pinnedBuildings: base.city?.pins?.map((pin) => pin.lotId) ?? [],
          pinnedColumns: base.nature?.keep.length ?? 0,
          regions: base.regions
            .filter((r, i) => JSON.stringify(r) === JSON.stringify(doc.regions[i]))
            .map((r) => r.id),
          assetVersions: base.city?.assets.map((a) => ({ id: a.id, version: a.version })) ?? [],
          omitted: (base.city?.omit ?? []).filter((id) => doc.city?.omit?.includes(id)),
        },
        worldWrites: 0,
      };
      if (editKey) this.requestKeys.set(editKey, editSignature);
      const { pngBase64: _png, ...receipt } = response;
      this.lastEdit = { signature: editSignature, candidate: this.candidate, reply: receipt };
      return response;
    } catch (e) {
      if (this.closed || signal.aborted) return failure('REVOKED', '授权已失效');
      return failure(
        this.revision === args.revision ? 'INVALID_PLAN' : 'STALE_REVISION',
        e instanceof Error ? e.message : String(e),
      );
    } finally {
      this.busy = false;
    }
  };
}
