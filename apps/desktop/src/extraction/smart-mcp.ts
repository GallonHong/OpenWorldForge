import {
  Channel,
  extractionRequest as invoke,
} from '../../../../packages/client/src/extraction/desktop';
import type { PackSource, XYZ } from '@owf/client';
import { reportMcp, type McpCredentials } from '../mcp/access';
import {
  captureSnapshot,
  capturePng,
  CaptureMaterials,
  renderMaterialCapture,
  renderCapture,
  resolvePixel,
  type CaptureView,
  type CaptureFrame,
} from '@owf/viewport';
import { bounds, pos, slot } from '../../../../packages/client/src/extraction';
import type { SmartAction, SmartCandidate, SmartJob } from './SmartJob';
import { annotate } from './anchor-capture';
import { surveyArea, frameSamples, visibleSurface } from './area-survey';
import {
  entityReport,
  trainingWarning,
} from '../../../../packages/client/src/extraction/entity-policy';

function capability(job: SmartJob, item?: SmartCandidate) {
  const src = job.src;
  const { restricted, stripped } = entityReport(src, item?.cells);
  return {
    mode: src.mode ?? 'lossless',
    restrictedCount: restricted.length,
    strippedCount: stripped.length,
    libraryAllowed: src.mode !== 'training' && (!item || !restricted.length),
  };
}

// Only the local desktop owns the snapshot, user grant and IndexedDB connection.
// The native allow-list checks names and wire types before posting to this channel.
type Args = {
  opId?: string;
  revision?: number;
  batchId?: string;
  candidateId?: string;
  targetId?: string;
  autoFill?: number;
  candidateIds?: string[];
  seeds?: XYZ[];
  positive?: XYZ[] | number[];
  negative?: XYZ[] | number[];
  shared?: XYZ[] | number[];
  points?: XYZ[];
  view?: CaptureView;
  axis?: 'X' | 'Y' | 'Z';
  level?: number;
  frameId?: string;
  x?: number;
  y?: number;
  crossX?: number;
  crossZ?: number;
  offset?: number;
  limit?: number;
};
type Message<A> = {
  id: number;
  name: string;
  scope: string;
  deadline: number;
  args: A;
  cancelled?: boolean;
};
export type Connection = {
  info: McpCredentials;
  close: () => void;
};
type LastFrame = {
  batchId: string;
  revision: number;
  source: ReturnType<typeof captureSnapshot>;
  frame: CaptureFrame;
};

// Use the complete revision, never just the requested page.
function catalogue(job: SmartJob, items: SmartCandidate[], stored: string[]) {
  const parents = new Set(items.map((item) => item.parent));
  const saved = new Set(stored);
  const summary = (item: SmartCandidate) => {
    const access = capability(job, item);
    return {
      ...access,
      id: item.id,
      kind: item.kind,
      name: item.name,
      parent: item.parent,
      count: item.cells.length,
      leaf: !parents.has(item.id),
      ready: access.libraryAllowed && !item.incomplete && !item.reasons.length,
      ...(item.guidance
        ? {
            mask: {
              positive: item.guidance.positive.length,
              negative: item.guidance.negative.length,
              shared: item.guidance.shared.length,
              editable: !item.manual && !item.guidance.edited && item.reasons.length > 0,
            },
          }
        : {}),
      reasons: [
        ...item.reasons,
        ...(access.restrictedCount ? ['含受阻方块，不能保存'] : []),
        ...(access.mode === 'training' ? [trainingWarning] : []),
      ],
      manual: item.manual,
      saved: saved.has(item.id),
    };
  };
  const leafTotal = items.filter((item) => !parents.has(item.id)).length;
  return { summary, leafTotal };
}

// Masks can overlap arbitrary objects. Only verified independent buildings
// may contribute root-level intersections. Keep child sibling rules intact.
function verifiedBuilding(c: SmartCandidate) {
  return !c.parent && c.kind === 'building' && !c.guidance && !c.incomplete && !c.reasons.length;
}

// One pass over sibling references, bounded by the session's 524,288
// references. Count a three-way intersection once in the aggregate.
function intersections(c: SmartCandidate, items: SmartCandidate[]) {
  const own = new Set(c.cells);
  const shared = new Set<number>();
  const sharedWith: { id: string; count: number }[] = [];
  for (const other of items) {
    if (c.parent !== other.parent || c.id === other.id) continue;
    if (!c.parent && (!verifiedBuilding(c) || !verifiedBuilding(other))) continue;
    let count = 0;
    for (const s of other.cells) {
      if (own.has(s)) {
        count++;
        shared.add(s);
      }
    }
    if (count) sharedWith.push({ id: other.id, count });
  }
  return { sharedCount: shared.size, sharedWith };
}

export function dispatcher(job: SmartJob, packs: readonly PackSource[] = []) {
  const materials = packs.length ? new CaptureMaterials([...packs]) : undefined;
  let last: LastFrame | undefined;
  const slots = (coords: XYZ[]) =>
    coords.map((p) => {
      if (p.some((n, i) => n < job.src.min[i]! || n >= job.src.min[i]! + job.src.size[i]!))
        throw Error('点位超出当前选区');
      return slot(p, job.src.size, job.src.min);
    });
  return async (
    name: string,
    args: Args,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> => {
    signal.throwIfAborted();
    const v = job.getSnapshot();
    const { revision, batchId } = v;
    const checkFrame = () => {
      signal.throwIfAborted();
      const current = job.getSnapshot();
      if (revision !== current.revision || batchId !== current.batchId)
        throw Error('候选已变更，旧帧失效');
    };
    const { summary, leafTotal } = catalogue(job, v.candidates, v.saved);
    if (args.batchId && args.batchId !== batchId) throw Error('批次已切换');
    if (name === 'survey_area')
      return {
        revision,
        batchId,
        ...surveyArea(job.blocks, job.src.min, job.src.size, args.crossX, args.crossZ),
      };
    if (name === 'list_candidates') {
      const start = args.offset ?? 0,
        end = start + (args.limit ?? 50);
      return {
        revision,
        batchId,
        ...capability(job),
        total: v.candidates.length,
        leafTotal,
        candidates: v.candidates.slice(start, end).map(summary),
        nextOffset: end < v.candidates.length ? end : null,
        stopped: v.stopped,
        undone: v.undone,
      };
    }
    if (name === 'get_batch')
      return {
        revision,
        batchId,
        stopped: v.stopped,
        busy: v.busy,
        undone: v.undone,
        saved: v.saved,
        ...capability(job),
        pending: v.candidates.map(summary).filter((c) => !c.ready),
        logs: v.logs.slice(-20),
      };
    if (name === 'inspect_candidate') {
      const c = job.candidate(args.candidateId!);
      const coords = (i: number) => pos(i, job.src.size, job.src.min);
      return {
        revision,
        batchId,
        ...summary(c),
        ...intersections(c, v.candidates),
        bounds: bounds(job.group(c)),
        evidence: c.evidence,
        ...(c.recommendedPins ? { recommendedPins: c.recommendedPins } : {}),
        ...(c.suggested
          ? {
              suggestedPins: {
                positive: c.suggested.positive.map(coords),
                negative: c.suggested.negative.map(coords),
                shared: c.suggested.shared.map(coords),
              },
            }
          : {}),
        ...(c.guidance
          ? {
              guidance: {
                positive: c.guidance.positive.map(coords),
                negative: c.guidance.negative.map(coords),
                shared: c.guidance.shared.map(coords),
              },
            }
          : {}),
      };
    }
    if (name === 'observe' || name === 'review') {
      const mask = name === 'review' ? job.candidate(args.candidateId!) : undefined;
      const advice = await job.advice(revision, args.targetId, mask?.id);
      checkFrame();
      const result: Record<string, unknown> = {
        ...advice,
        revision,
        batchId,
        ...capability(job, mask),
      };
      if (mask) {
        result.mask = { ...summary(mask), incomplete: mask.incomplete };
        if (!capability(job, mask).libraryAllowed) {
          result.risks = [...(advice.risks as string[]), '该模式或受阻方块不允许入库'];
          if (result.verdict === 'consistent') result.verdict = 'inspect';
        }
      }
      if (!args.view && !args.axis) return result;
      const axis = args.axis === 'X' ? 0 : args.axis === 'Y' ? 1 : 2;
      const view = args.view ?? (['right', 'top', 'front'] as const)[axis];
      // A missing roof or wing belongs to the comparison, not the mask.
      // Draw the union and distinguish additions from omissions by colour.
      const comparison = mask && args.targetId ? job.candidate(args.targetId) : undefined;
      const blocks = mask ? job.group(mask) : job.blocks;
      const source = captureSnapshot(
        (comparison ? [...new Set([...blocks, ...job.group(comparison)])] : blocks).filter(
          visibleSurface,
        ),
      );
      const options = {
        size: 512,
        slice:
          args.level === undefined
            ? undefined
            : ({ axis, min: args.level, max: args.level } as const),
      };
      let { frame, material } = await renderMaterialCapture(
        source,
        view,
        options,
        materials,
        signal,
      );
      checkFrame();
      const mark = (frame: CaptureFrame) =>
        annotate(
          frame,
          source.cells,
          job.src.min,
          job.src.size,
          [
            ...((advice.anchors ?? advice.suggestions ?? []) as { id: number; role: string }[]),
            ...((advice.questions ?? []) as { id: number; role: string }[]),
          ],
          mask && comparison
            ? { mask: new Set(mask.cells), source: new Set(comparison.cells) }
            : undefined,
        );
      let marked = mark(frame);
      // The native bridge caps the entire JSON reply at 1 MiB. Keep the
      // original resolution, overlay coordinates and exact pixel IDs.
      if (marked.pngBase64.length > 840_000 && material.mode === 'local') {
        frame = renderCapture(source, view, options);
        material = { mode: 'schematic', percent: 0, reason: '材质图超出传输预算' };
        marked = mark(frame);
      }
      last = { batchId, revision, source, frame };
      return {
        ...result,
        view,
        frameId: frame.camera.frameId,
        size: frame.camera.size,
        material,
        ...marked,
      };
    }
    if (name === 'capture_slice') {
      const blocks = args.candidateId ? job.group(job.candidate(args.candidateId)) : job.blocks;
      if ((args.axis === undefined) !== (args.level === undefined))
        throw Error('请同时给出 axis 和 level');
      const axis = args.axis === 'X' ? 0 : args.axis === 'Y' ? 1 : 2;
      const source = captureSnapshot(blocks.filter(visibleSurface));
      const { frame, material } = await renderMaterialCapture(
        source,
        args.view!,
        {
          size: 320,
          slice: args.level === undefined ? undefined : { axis, min: args.level, max: args.level },
        },
        materials,
        signal,
      );
      checkFrame();
      const png = new Uint8Array(await (await capturePng(frame)).arrayBuffer());
      checkFrame();
      let binary = '';
      for (let i = 0; i < png.length; i += 8192)
        binary += String.fromCharCode(...png.subarray(i, i + 8192));
      last = { batchId, revision, source, frame };
      return {
        revision,
        frameId: frame.camera.frameId,
        size: frame.camera.size,
        view: args.view,
        material,
        samples: frameSamples(frame.ids, frame.camera.size),
        pngBase64: btoa(binary),
      };
    }
    if (name === 'resolve_pixel') {
      if (!last || last.batchId !== batchId || last.revision !== revision)
        throw Error('请重新取景');
      return {
        revision,
        hit: resolvePixel(last.source, last.frame, args.frameId!, args.x!, args.y!),
      };
    }
    if (!args.opId || args.batchId !== batchId) throw Error('缺少操作编号或批次已切换');
    return job.replay(args.opId, { name, args }, async () => {
      signal.throwIfAborted();
      if (job.getSnapshot().revision !== args.revision || job.getSnapshot().batchId !== batchId)
        throw Error('候选已变化，请重新查询');
      if (name === 'stop_batch') {
        await job.stop();
        return { batchId, revision, stopped: true };
      }
      if (name === 'undo_batch') {
        return {
          batchId,
          undone: true,
          ...(await job.undoBatch(signal)),
          revision: job.getSnapshot().revision,
        };
      }
      if (name === 'store_candidates') {
        if (job.src.mode === 'training') throw Error(trainingWarning);
        return { batchId, revision, ...(await job.store(args.candidateIds!, signal)) };
      }
      let action: SmartAction;
      switch (name) {
        case 'point': {
          const fromIds = (v: number[] | XYZ[] = []) =>
            v.map((n) => {
              if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 1_000_000)
                throw Error('请使用观察中的锚点编号');
              return n - 1;
            });
          action = {
            op: 'guide',
            ids: args.candidateId ? [args.candidateId] : [],
            slots: fromIds(args.positive),
            negative: fromIds(args.negative),
            shared: fromIds(args.shared),
            anchorRequest: { targetId: args.targetId, autoFill: args.autoFill },
          };
          break;
        }
        case 'guide_mask':
          action = {
            op: 'guide',
            ids: args.candidateId ? [args.candidateId] : [],
            slots: slots(args.positive as XYZ[]),
            negative: slots((args.negative ?? []) as XYZ[]),
            shared: slots((args.shared ?? []) as XYZ[]),
          };
          break;
        case 'scan_region':
          action = { op: 'scan' };
          break;
        case 'select_by_seeds': {
          const points = slots(args.seeds!);
          action =
            points.length === 1
              ? { op: 'focus', slots: points }
              : { op: 'split', ids: [args.candidateId!], slots: points };
          if (points.length > 1 && !args.candidateId) throw Error('拆分需要指定 candidateId');
          break;
        }
        case 'merge_selection':
          action = { op: 'merge', ids: args.candidateIds };
          break;
        case 'mark_shared':
          action = { op: 'share', ids: args.candidateIds, slots: slots(args.points!) };
          break;
        case 'subtract_selection':
          action = { op: 'subtract', ids: [args.candidateId!], slots: slots(args.points!) };
          break;
        default:
          throw Error('未开放该操作');
      }
      const next = await job.edit({ ...action, automatic: true }, signal);
      last = undefined;
      const changed = catalogue(job, next.candidates, job.getSnapshot().saved);
      const mask =
        name === 'guide_mask' || name === 'point'
          ? next.candidates.find(
              (c) =>
                c.guidance &&
                (args.candidateId
                  ? c.id === args.candidateId
                  : !v.candidates.some((old) => old.id === c.id)),
            )
          : undefined;
      if (name === 'point' && mask?.guidance) {
        const ids = (group: number[]) => group.map((s) => s + 1);
        const g = mask.guidance;
        return {
          batchId,
          revision: next.revision,
          mask: { ...changed.summary(mask), incomplete: mask.incomplete },
          pins: { positive: ids(g.positive), negative: ids(g.negative), shared: ids(g.shared) },
          next: '用 review 核对 mask.id 和原 targetId。调整时提交完整三组编号，保留人工确认。',
        };
      }
      return {
        ...(mask
          ? {
              mask: changed.summary(mask),
              next: '使用 inspect_candidate 复核三维点与边界。仅用户可确认和导出标注。',
            }
          : {}),
        batchId,
        revision: next.revision,
        ...capability(job),
        total: next.candidates.length,
        leafTotal: changed.leafTotal,
        candidates: next.candidates.slice(0, 50).map(changed.summary),
      };
    });
  };
}

export async function openGuide(
  job: SmartJob,
  expire: () => void,
  packs: readonly PackSource[] = [],
): Promise<Connection> {
  return openDesktopMcp(job.getSnapshot().batchId, dispatcher(job, packs), expire);
}

// A single native bridge owns the current grant, deadlines and cancellation.
export async function openDesktopMcp<A>(
  batchId: string,
  call: (name: string, args: A, signal: AbortSignal) => Promise<Record<string, unknown>>,
  expire: () => void,
  domain?: 'planning-preview' | 'planning-draft',
): Promise<Connection> {
  const channel = new Channel<Message<A>>();
  const scope = crypto.randomUUID();
  const secret = (crypto.randomUUID() + crypto.randomUUID()).replaceAll('-', '');
  const pending = new Map<number, AbortController>();
  let closed = false;
  let status: ReturnType<typeof reportMcp> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  function close(native = false) {
    if (closed) return;
    closed = true;
    status?.ended();
    clearTimeout(timeout);
    pending.forEach((c) => c.abort());
    if (!native) void invoke('extraction_mcp_close', { scope }).catch(() => {});
  }
  channel.onmessage = (msg) => {
    if (closed || scope !== msg.scope) return;
    if (msg.name === '__revoked__') {
      close(true);
      expire();
      return;
    }
    if (msg.cancelled) {
      pending.get(msg.id)?.abort();
      return;
    }
    if (msg.deadline <= Date.now()) return;
    status?.received();
    const ctrl = new AbortController();
    pending.set(msg.id, ctrl);
    const timer = setTimeout(() => ctrl.abort(), msg.deadline - Date.now());
    void (async () => {
      try {
        const result = await call(msg.name, msg.args, ctrl.signal).catch((err) => ({
          error: {
            code: 'operation_failed',
            message: err instanceof Error ? err.message : String(err),
          },
        }));
        if (!closed && !ctrl.signal.aborted && msg.deadline > Date.now())
          await invoke('extraction_mcp_reply', { scope, id: msg.id, result });
      } finally {
        clearTimeout(timer);
        pending.delete(msg.id);
      }
    })().catch(() => ctrl.abort());
  };
  const { port, expiresAt } = await invoke<{ port: number; expiresAt: number }>(
    'extraction_mcp_open',
    { scope, secret, channel, batchId, ...(domain ? { domain } : {}) },
  ).catch((e: unknown) => {
    close();
    const reason = e instanceof Error ? e.message : String(e);
    throw Error(reason.replaceAll(secret, '***').replaceAll(scope, '***').slice(0, 300));
  });
  if (closed) throw Error('授权已撤销，请重新启用 MCP。');
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= Date.now()
  ) {
    close();
    throw Error('本机端口或授权期限无效，请重新启用 MCP。');
  }
  const info = { port, expiresAt, secret };
  const revoke = () => {
    if (closed) return;
    close();
    expire();
  };
  status = reportMcp(domain ?? 'extraction', info, revoke);
  timeout = setTimeout(revoke, expiresAt - Date.now());
  return { info, close: () => close() };
}
