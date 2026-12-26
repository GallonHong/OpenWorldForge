// A small, offline Chinese/English action directory shared by every MCP client.
// No embeddings, credentials, server introspection or arbitrary tool dispatch.
import { randomUUID } from 'node:crypto';

const hints = {
  survey_area: [
    '调研地图 调研街区 街道 路网 道路 水岸 地表 高差 岸线 坡度 断面 survey_area survey terrain riverbank',
    '先查当前选区的最高可见方块。crossX 和 crossZ 是可选的世界坐标。用 capture_slice 的 samples 在图内反查，再换交点读断面。',
  ],
  observe: [
    '观察 查看编号 点位编号 锚点编号 编号图 观察点 observe',
    '先观察，记住点编号和修订。targetId 是原候选编号。看整个选区时省略 targetId，随后 point 也省略。',
  ],
  point: [
    '编号打点 编号点选 编号圈选 按编号分割 自动补点 编号补点 point',
    '从同一范围的 observe 结果选编号。每次提交完整点组，最多 64 个互不重复的编号。拿到蒙版编号后用 review 复核。',
  ],
  review: [
    '复核蒙版 检查漏选 检查误选 蒙版对照 复查蒙版 review',
    '只读比较 point 生成的蒙版与目标。需修正时把蒙版编号作为 candidateId，再用 point 提交完整点组。不能代替用户确认。',
  ],
  guide_mask: [
    '三维蒙版 蒙版 蒙板 正点 负点 正负点 共享点 多点圈选 mask foreground background',
    '同一个目标的多个正点都放入 positive。negative 排除邻物，shared 标记共墙。传完整的世界 XYZ 点集，合计最多 64 格。细化时先查详情并保留旧点，不替用户确认。',
  ],
  list_candidates: ['查找 查看 对象 建筑 店铺 家具 选区 list show', '先看有哪些对象和编号。'],
  inspect_candidate: [
    '详情 边界 尺寸 坐标 归属 交集 共墙格数 inspect detail intersection',
    '查看边界、同级交集和待核原因。若有 suggestedPins，可用于 guide_mask 新建独立蒙版。',
  ],
  scan_region: ['识别 扫描 分栋 找楼 自动 scan detect', '在本次范围重新识别。已有纠错时不要重扫。'],
  select_by_seeds: [
    '选择 内饰 装饰 桌子 花盆 家具 拆分 分开 重拆 重分 重新分割 split select',
    '一个方块坐标找内饰。多个坐标在给定对象内拆分。',
  ],
  merge_selection: ['合并 附翼 拼回 merge join', '选择同层对象合并。'],
  subtract_selection: [
    '扣除 去掉 排除 移除方块 路灯 减去 remove subtract',
    '从一个候选中扣除指定的实心格。',
  ],
  mark_shared: ['共享 共墙 shared wall', '标记相邻单元共同拥有的墙格。'],
  capture_slice: [
    '截图 视图 剖面 剖切 切片 取图 拍照 楼层 俯视 侧视 capture image slice',
    '取得正交图。剖切时同时给 axis 和世界格 level，不填则看全高。',
  ],
  resolve_pixel: ['像素 反查 坐标 pixel', '用刚才的图像编号和像素坐标反查方块。'],
  store_candidates: [
    '保存 资产库 素材库 加入 入库 提取 收录 save store collect',
    '只保存选中的可入库对象。待核项会单独列出。',
  ],
  get_batch: ['进度 记录 状态 结果 batch status history', '检查本批结果和待核对象。'],
  stop_batch: ['停止 暂停 取消 stop cancel', '停止本批，保留已完成的素材。'],
  undo_batch: ['撤销 撤回 undo revert', '撤回本批新增项，保留后续修改。'],
};
const failure = (message) => ({
  error: { code: 'guide_input', message },
  next: { tool: 'owf_help', arguments: { query: '查看对象' } },
});
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export function guidedTools(tools) {
  const guided = process.env.OWF_MCP_MODE !== 'classic';
  const help = {
    name: 'owf_help',
    description:
      '先用我。用中文或英文说目标，例如“商铺入库”。编号分割依次查 observe、point、review。只查询当前选区，返回下一步可直接调用的 owf_run 参数。不要猜编号。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        offset: { type: 'integer', minimum: 0, description: '翻页时使用上次返回的 nextOffset' },
        query: { type: 'string', maxLength: 256, description: '目标或动作名。不填则列出对象。' },
      },
    },
  };
  const run = {
    name: 'owf_run',
    description:
      '执行 owf_help 返回的一个动作。按用户范围操作，遇到待核只跳过该项。失败先查状态，禁止猜坐标和版本。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: guided
          ? { type: 'string', description: '从 owf_help 的 arguments.action 原样复制' }
          : { type: 'string', enum: tools.map((t) => t.name) },
        input: { type: 'object', description: '照抄帮助返回的 input，按用户目标选编号。' },
      },
    },
  };
  return guided ? [help, run] : [...tools, help, run];
}
const mutating = new Set([
  'point',
  'guide_mask',
  'store_candidates',
  'undo_batch',
  'stop_batch',
  'scan_region',
  'select_by_seeds',
  'merge_selection',
  'mark_shared',
  'subtract_selection',
]);
function intentOf(query) {
  const q = query.normalize('NFKC').trim().toLowerCase();
  const asksMask = /蒙版|蒙板|正负点|正点|负点|共享点|\bmask\b/.test(q);
  const inspectMask = asksMask && /查看|详情|检查|inspect|status|是否|只看|查询/.test(q);
  const onlyRead =
    inspectMask ||
    /只(?:看|读|查|查询|预览|显示)|别改|不执行|仅(?:查|查看|预览)|哪些(?:可以|能)|是否|only (show|list|inspect)|read.only/.test(
      q,
    );
  const denied = new Set();
  if (asksMask && /细化|创建|引导|打点|正点|负点|正负点|新建|共享点|refine|create/.test(q))
    denied.add('store_candidates');
  const positive = [];
  for (const clause of q.split(/[,。;！!\n]+/)) {
    const match =
      /不要|禁止|(?<![识区分特类个级])别|不许|暂不|先不|不用|不(?:保存|入库|撤销|撤回|修改|提交)|do not|don't|never/.exec(
        clause,
      );
    if (!match) {
      positive.push(clause);
      continue;
    }
    positive.push(clause.slice(0, match.index));
    const rest = clause.slice(match.index);
    let known = false;
    for (const action of mutating) {
      if (rest.includes(action) || hints[action][0].split(' ').some((k) => rest.includes(k))) {
        denied.add(action);
        known = true;
      }
    }
    if (!known) for (const action of mutating) denied.add(action);
  }
  // Defer a later save until the model has the resulting revision and IDs.
  // In particular, 识别 and 分别 contain 别 but are not negation.
  if (
    /(?:扫描|分栋|识别|重拆|重分|拆分|合并|拆开|split|scan|merge).*(?:然后|再|之后|随后|then).*(?:入库|保存|收录|store|save)/.test(
      positive.join(' '),
    )
  )
    denied.add('store_candidates');
  return { q: positive.join(' ').trim(), onlyRead, denied, inspectMask };
}
function rank({ q, onlyRead, denied, inspectMask }, tools) {
  if (
    /调研地图|调研街区|河岸|水岸|街道|道路|路网|地表高差|地形断面|断面|\bsurvey(?:_area)?\b/i.test(
      q,
    ) &&
    !/(?:打点|分栋|入库|拆分|扫描|合并|撤销|\bpoint\b)/.test(q) &&
    tools.some((t) => t.name === 'survey_area')
  )
    return ['survey_area', 'capture_slice'];
  // Match whole action names. In particular "preview" isn't a review and
  // "checkpoint" must never become a point-writing request.
  const numbered =
    q.match(/\b(observe|point|review)\b/)?.[1] ??
    (/复核蒙[版板]|检查[漏误]选|蒙[版板]对照|复查蒙[版板]/.test(q)
      ? 'review'
      : /观察|查看编号|点位编号|锚点编号|编号图|观察点/.test(q)
        ? 'observe'
        : /编号(?:打点|点选|圈选|补点|分割)|自动补点|用编号|按编号/.test(q)
          ? 'point'
          : undefined);
  if (numbered && !denied.has(numbered)) {
    if (numbered === 'point' && onlyRead) return ['observe'];
    return [numbered];
  }
  const scored = tools
    .filter(
      ({ name }) =>
        !['observe', 'point', 'review'].includes(name) &&
        !denied.has(name) &&
        (!onlyRead || !mutating.has(name)),
    )
    .map(({ name }) => {
      if (inspectMask && name === 'inspect_candidate') return { name, score: 100 };
      const score =
        name === q
          ? 1000
          : (hints[name]?.[0] ?? '')
              .split(' ')
              .reduce((s, k) => s + (k && q.includes(k) ? k.length : 0), 0);
      // Prefer the requested outcome over nouns such as "店铺" in “店铺入库”.
      const intent = ['undo_batch', 'stop_batch'].includes(name)
        ? 30
        : name === 'store_candidates'
          ? 12
          : name === 'list_candidates'
            ? 0
            : 3;
      if (
        name === 'guide_mask' &&
        score &&
        !/查看|详情|检查|inspect|status|是否|入库|保存|存储|store|save/.test(q)
      )
        return { name, score: score + 18 };
      return { name, score: score ? score + intent : 0 };
    })
    .sort((a, b) => b.score - a.score);
  const best = scored
    .filter((s) => s.score > 0)
    .slice(0, 3)
    .map((s) => s.name);
  return best.length ? best : ['list_candidates'];
}
export async function guidedCall(name, args, tools, call) {
  if (!object(args)) return failure('参数应为对象');
  if (name === 'owf_run') {
    if (
      Object.keys(args).some((k) => !['action', 'input'].includes(k)) ||
      !tools.some((t) => t.name === args.action) ||
      !Object.hasOwn(hints, args.action)
    )
      return failure('请使用帮助中列出的动作，将参数放入 input');
    const input = Object.hasOwn(args, 'input') ? args.input : {};
    if (!object(input)) return failure('input 必须是对象');
    const rule = tools.find((t) => t.name === args.action).inputSchema;
    const missing = (rule.required ?? []).filter((k) => !Object.hasOwn(input, k));
    if (
      ['capture_slice', 'observe'].includes(args.action) &&
      Object.hasOwn(input, 'axis') !== Object.hasOwn(input, 'level')
    ) {
      return {
        ...failure(
          '剖切需要同时传 axis（X、Y 或 Z）与 level（整数世界坐标），完整视图请同时省略。',
        ),
        next: { tool: 'owf_help', arguments: { query: args.action } },
      };
    }
    if (missing.length)
      return {
        ...failure('缺少 ' + missing.join('、')),
        next: { tool: 'owf_help', arguments: { query: args.action } },
      };
    const result = await call(args.action, input);
    if (result?.error)
      return { ...result, next: { tool: 'owf_help', arguments: { query: args.action } } };
    return result;
  }
  if (
    name !== 'owf_help' ||
    Object.keys(args).some((k) => k !== 'query' && k !== 'offset') ||
    (args.offset !== undefined && (!Number.isSafeInteger(args.offset) || args.offset < 0)) ||
    typeof (args.query ?? '') !== 'string' ||
    (args.query?.length ?? 0) > 256
  )
    return failure('query 请用简短的一句话');
  const snapshot = await call('list_candidates', {
    limit: 25,
    ...(args.offset === undefined ? {} : { offset: args.offset }),
  });
  if (snapshot.error) return snapshot;
  const original = args.query ?? '';
  const intent = intentOf(original);
  const query = original.normalize('NFKC');
  const rows = snapshot.candidates ?? [];
  const ids = rows.filter((r) => r.ready === true).map((r) => r.id);
  const kind = /商铺|单店|店铺|间店|这排店|每家店|shop/i.test(query)
    ? 'unit'
    : /共用空间|共用车库|公共车库|shared space/i.test(query)
      ? 'space'
      : /整栋|整楼|整座|独栋|整幢|building/i.test(query)
        ? 'building'
        : /组合|桌椅/.test(query)
          ? 'set'
          : /单件|花盆/.test(query)
            ? 'object'
            : null;
  // p0_1 and p0_10 (also “首层单元 1” and “首层单元 10”) are different targets.
  const tokens = new Set(query.match(/[A-Za-z0-9_.:-]+/g) ?? []);
  const namedIds = new Set(query.match(/\bp\d+_\d+\b/g) ?? []);
  const specified = rows.filter((r) => {
    if (tokens.has(r.id)) return true;
    if (!r.name) return false;
    const offset = query.indexOf(r.name);
    return offset >= 0 && !/[0-9]/.test(query[offset + r.name.length] ?? '');
  });
  const pool = specified.length ? specified : rows;
  const mentioned = rows.filter((r) => specified.includes(r) || namedIds.has(r.id));
  const targets = mentioned.filter((r) => !r.mask);
  const masks = mentioned.filter((r) => r.mask);
  const offPage = [...namedIds].some((id) => !rows.some((r) => r.id === id));
  const matches = pool.filter(
    (r) =>
      r.ready === true &&
      !r.saved &&
      (!r.mask || specified.length > 0) &&
      (!kind || r.kind === kind) &&
      (r.kind !== 'unit' || r.leaf !== false || specified.length > 0),
  );
  const canSuggestGroup =
    specified.length > 0 ||
    ((kind === 'unit' || kind === 'building' || kind === 'space') &&
      !/除了|除外|只要|只取|只保存|except|only|第[一二三四五六七八九0-9]/i.test(query));
  const actions = rank(intent, tools).map((action) => {
    const schema = tools.find((t) => t.name === action).inputSchema;
    const input = {};
    for (const key of schema.required ?? []) {
      if (key === 'revision') input.revision = snapshot.revision;
      if (key === 'opId') input.opId = randomUUID();
      if (key === 'batchId') input.batchId = snapshot.batchId;
      if (key === 'view') input.view = 'top';
      if (key === 'candidateId' && pool.length === 1 && action !== 'review')
        input.candidateId = pool[0].id;
      if (
        key === 'candidateIds' &&
        action === 'store_candidates' &&
        !/除了|除外|except|不含|排除|(?:第|前|后|最后|左边|右边)[一二两三四五六七八九十0-9]|\b(?:first|last)\b/i.test(
          query,
        ) &&
        ![...tokens].some((t) => /^p\d+_\d+$/.test(t) && !rows.some((r) => r.id === t)) &&
        matches.length &&
        (canSuggestGroup || (matches.length === 1 && (kind || rows.length === 1)))
      )
        input.candidateIds = matches.map((m) => m.id);
    }
    const options = {};
    if (action === 'survey_area') {
      for (const axis of ['X', 'Z']) {
        const match = new RegExp(axis + '\\s*[=：:]\\s*(-?\\d+)', 'i').exec(query);
        if (match && Number.isSafeInteger(Number(match[1])))
          input['cross' + axis] = Number(match[1]);
      }
      options.crossX = '可选，交点世界 X，默认居中';
      options.crossZ = '可选，交点世界 Z，默认居中';
    }
    const views = ['top', 'front', 'back', 'left', 'right', 'bottom'];
    const numbered = ['observe', 'point', 'review'].includes(action);
    if (numbered) {
      if (targets.length === 1) input.targetId = targets[0].id;
      if (
        action !== 'observe' &&
        masks.length === 1 &&
        (action === 'review' || masks[0].mask.editable)
      )
        input.candidateId = masks[0].id;
      options.targetId = '原候选编号。省略时使用全局点编号，勿混用不同范围的编号。';
      if (action === 'point') {
        Object.assign(options, {
          candidateId: '细化已有可编辑蒙版时填写，新建时省略',
          positive: '至少一个同一目标的实心点编号，使用整数数组，不要传 XYZ',
          negative: '排除相邻物体的点编号数组，可省略',
          shared: '保留共墙的点编号数组，可省略',
          autoFill: '含所传三组点在内的总数上限，1 至 64。省略时只使用给出的编号。',
        });
      } else {
        options.view = views;
        const named = query.toLowerCase().match(/\b(top|front|back|left|right|bottom)\b/)?.[1];
        const view =
          named ??
          [/俯视|顶视|顶部/, /正视|正面/, /后视|背面/, /左视|左侧/, /右视|右侧/, /仰视|底视|底部/]
            .map((re, i) => (re.test(query) ? views[i] : undefined))
            .find(Boolean);
        if (view) input.view = view;
        else if (/截图|取图|看图|编号图|图像/.test(query)) input.view = 'top';
        if (action === 'review')
          options.candidateId = '填 point 返回的蒙版编号，不能用原候选编号替代';
        else
          Object.assign(options, {
            axis: ['X', 'Y', 'Z'],
            level: '剖切时与 axis 一起传整数世界格坐标',
          });
      }
    }
    const needs = (schema.required ?? []).filter((k) => input[k] === undefined);
    if (
      numbered &&
      (targets.length > 1 ||
        (action === 'observe' && masks.length && !targets.length) ||
        (offPage && (action !== 'review' || input.candidateId)))
    ) {
      // Never fall back to the full selection after an ambiguous or off-page
      // target. The caller must request the next page or disambiguate first.
      delete input.targetId;
      needs.push('targetId');
    }
    if (
      action === 'point' &&
      !input.candidateId &&
      (masks.length || /细化|继续|调整|refine|adjust/i.test(query))
    )
      needs.push('candidateId');
    if (action === 'guide_mask') {
      const target = specified.length === 1 ? specified[0] : undefined;
      if (target?.mask?.editable) input.candidateId = target.id;
      else if (specified.length || /细化|继续|调整|补点|refine|adjust/i.test(query))
        needs.push('candidateId');
    }
    if (action === 'select_by_seeds' && /拆|重分|重新分割|分开|split/i.test(query)) {
      if (pool.length === 1) input.candidateId = pool[0].id;
      else needs.push('candidateId');
    }
    if (
      (action === 'capture_slice' || action === 'observe') &&
      !/断面|街道|调研|路网|水岸|河岸|道路|survey_area/i.test(query)
    ) {
      if (action === 'capture_slice' && specified.length === 1) input.candidateId = specified[0].id;
      const plane = /\b([xyz])\s*[=：:]\s*(-?\d+)\b/i.exec(query);
      if (plane && Number.isSafeInteger(Number(plane[2]))) {
        input.axis = plane[1].toUpperCase();
        input.level = Number(plane[2]);
      }
    }
    return {
      purpose: hints[action]?.[1],
      ...(Object.keys(options).length ? { options } : {}),
      ...(action === 'guide_mask'
        ? {
            options: {
              candidateId: '仅细化未锁定的自动蒙版时提供',
              positive: '至少一个实心方块 [X,Y,Z]，多点指同一对象',
              negative: '排除点数组，可省略',
              shared: '共墙点数组，可省略',
            },
          }
        : {}),
      ...(action === 'capture_slice'
        ? {
            options: {
              view: views,
              candidateId: '可选的当前对象编号',
              axis: ['X', 'Y', 'Z'],
              level: '与 axis 同时传入的整数世界坐标',
            },
          }
        : {}),
      tool: 'owf_run',
      arguments: { action, input },
      needs: needs.map((field) => ({ field, schema: schema.properties[field] })),
    };
  });
  const primary = actions[0].arguments.action;
  const numberedNext = {
    observe: '核对 targetId 后调用 observe。保留点编号，接着用 owf_help 查询 point。',
    point:
      '先调用 observe 取得同一目标的点编号，补齐 needs 后再调用 point。不要用候选编号、像素或 XYZ 充当点。',
    review: '使用 point 返回的蒙版编号作为 candidateId。需对照原候选时另填 targetId。',
  }[primary];
  return {
    scope: '当前选区。先核对对象，再执行。只用返回的编号。',
    batchId: snapshot.batchId,
    revision: snapshot.revision,
    candidates: rows.map(
      ({ id, kind, name, ready, parent, saved, reasons, leaf, count, mask }) => ({
        id,
        ...(mask ? { mask } : {}),
        leaf,
        count,
        kind,
        name,
        ready,
        parent,
        saved,
        ...(ready ? {} : { reason: reasons?.[0] }),
      }),
    ),
    total: snapshot.total,
    leafTotal: snapshot.leafTotal,
    nextOffset: snapshot.nextOffset,
    actions,
    ...(!query
      ? {
          examples: [
            '调研街区与道路',
            '观察编号图',
            '按编号分割',
            '复核蒙版',
            '查看对象',
            '商铺入库',
            '查找家具',
            '查看剖面',
            '批次进度',
            '撤回本批',
          ],
        }
      : {}),
    ...(process.env.OWF_MCP_MODE !== 'classic'
      ? {
          next:
            numberedNext ??
            (actions[0].needs.length
              ? '补齐 needs 的字段。点位先取图，再用像素反查。'
              : '核对选择后将第一项 arguments 交给 owf_run。'),
          ...(snapshot.nextOffset != null
            ? { more: { tool: 'owf_help', arguments: { query, offset: snapshot.nextOffset } } }
            : {}),
        }
      : {}),
    tip:
      actions[0]?.arguments?.action === 'survey_area'
        ? '只读调研当前选区。用世界坐标调整断面，换观察范围需要重新授权。'
        : numberedNext
          ? '每次只圈一个目标。先补齐 needs，若对象不在当前页请翻页。修改后重查修订，重试沿用相同参数和 opId。'
          : !ids.length
            ? '当前页没有可入库对象，请检查待核原因或尝试识别。'
            : '仅在用户要求该动作时执行。补齐 needs 中的字段，重复请求沿用原 opId。',
  };
}
