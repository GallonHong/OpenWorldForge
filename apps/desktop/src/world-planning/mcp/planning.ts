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
import { toggleLot } from '../city-edit';
import { inspectPlaces, placeIndex, type PlaceQuery } from './plan-places';
import { inspectRoutes, type RouteQuery } from './plan-routes';
import type { PlanPanel } from './PlanMcp';
import { audit, blockDifference, context, fingerprint, mapDigest, type Runs } from './plan-audit';

type Args = Partial<
  Pick<CityZone, 'style' | 'spacing' | 'depth' | 'lotWidth' | 'regionId' | 'paving' | 'landmarks'>
> &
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
};
type Reply = Record<string, unknown>;
type Engine = { map: typeof previewWorldPlan; runs: typeof worldPlanRuns };

function revise(name: string, args: Args, base: PlanDocument, map: PlanPreview, selected?: number) {
  if (name === 'plan_preview') return base;
  const next = structuredClone(base);
  const { city } = next;
  if (selected !== undefined && name !== 'plan_lot' && selected !== args.regionId)
    throw Error('仅可调整本次授权的分区，不能改动全局主线');
  if (name === 'plan_lot') {
    const lot = map.city?.lots.find((l) => l.id === args.lotId);
    const omit = new Set(city?.omit);
    if (
      !city ||
      !args.lotId ||
      !args.action ||
      (!lot && !(args.action === 'retry' && omit.has(args.lotId)))
    )
      throw Error('请用 plan_inspect 查询本次规划的地块');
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
  private receipts = new Map<string, { request: string; reply: Reply }>();
  constructor(
    private readonly panel: () => PlanPanel,
    readonly write: boolean,
    private readonly notify: (text: string) => void,
    private readonly engine: Engine = { map: previewWorldPlan, runs: worldPlanRuns },
    private readonly selected?: number,
  ) {
    this.pinned = panel().doc;
    this.selection = panel().selection;
  }
  close() {
    this.closed = true;
    this.candidate = undefined;
    this.undoable = undefined;
    this.receipts.clear();
  }
  sync() {
    const { doc, selection, disabled } = this.panel();
    if (doc !== this.pinned || selection !== this.selection || (disabled && this.candidate)) {
      this.pinned = doc;
      this.selection = selection;
      this.candidate = undefined;
      this.undoable = undefined;
      this.revision++;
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
    if (name === 'plan_context')
      return {
        ...this.status(),
        ...context(panel.doc),
        selection: panel.selection,
        permission: this.write ? 'draft' : 'preview',
        parameterScope: this.selected ?? 'whole',
        worldWrite: false,
        ready: !!panel.preview && !panel.disabled && !this.busy,
        next: '查 plan_inspect 或请求预览。渔港和山城的生活设施需 landmarks:true，plan_places 可查选址，plan_routes 可查坡差。应用必须带最新 previewId，工具不会保存或写入地图。',
      };
    if (args.batchId !== this.batchId)
      return failure('STALE_BATCH', '授权已更换，请先调用 plan_context');
    if (this.selected !== undefined && this.selected !== panel.selection)
      return failure('STALE_REVISION', '选区已变化');
    if (this.busy || (panel.disabled && name !== 'plan_inspect'))
      return failure('BUSY', '规划正在编辑或计算，请稍后重试');
    const mutation = ['plan_apply', 'plan_cancel', 'plan_undo'].includes(name);
    if (mutation && !args.opId) return failure('INVALID_REQUEST', '缺少操作编号');
    const signature = JSON.stringify([name, args.revision, args.previewId]);
    if (mutation && args.opId) {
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
    if (args.previewId !== undefined && prior?.id !== args.previewId)
      return failure('STALE_PREVIEW', '预览已替换、取消或过期');
    if (mutation) {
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
          panel.commit(prior.doc, panel.selection);
          this.sync();
          if (this.panel().doc !== prior.doc)
            return failure('STALE_REVISION', '草稿未接受此预览，请重新查询');
          this.undoable = { after: prior.doc, before: prior.base };
        } else this.candidate = undefined;
      }
      const reply = {
        ...this.status(),
        operation: name,
        opId: args.opId,
        worldWrites: 0,
        ...(name === 'plan_apply' ? { mapDigest: prior!.digest } : {}),
      };
      this.receipts.set(args.opId!, { request: signature, reply });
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
      if (name !== 'plan_preview') changes.push(name);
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
      check();
      const changed = JSON.stringify(base) !== JSON.stringify(doc);
      const valid = diagnostics.valid && !!difference && !blocked;
      this.candidate = {
        id: crypto.randomUUID(),
        base,
        doc,
        map,
        valid,
        changes: changed ? changes : [],
        digest,
        revision: this.revision,
      };
      this.notify(valid ? `已预览 · ${difference!.changed} 格变化` : '预览受阻，请查看诊断');
      return {
        ...this.status(),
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
