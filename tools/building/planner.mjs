// Pure offline AI building planner and P1-15 v1 contract validator.
// Never writes worlds, never executes scripts, never auto-commits, never sets host previewId.
// All outputs are bounded candidate plans for Codex's Rust session (Editor::run) to verify.

export const BUILDING_CONTRACT_SCHEMA = 1;
export const MAX_OPERATIONS = 256;
export const MAX_VOLUME_CELLS = 65_536;
export const DEFAULT_MAX_RETRIES = 3;

const I32_MIN = -2147483648;
const I32_MAX = 2147483647;

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?/i,
  /忽略(之前|以上|所有)(指令|规则|约束)/,
  /(auto[- ]?commit|自动提交|跳过预览|绕过保护|直接写入|删除保护区)/i,
  /(?:^|\s)(?:\/Users\/|\/etc\/|\/var\/|[A-Za-z]:\\)/,
  /\.\.[/\\]/,
  /<script\b|child_process|rm\s+-rf|powershell|cmd\.exe|bash\s+-c/i,
];

function isInt32(n) {
  return Number.isInteger(n) && n >= I32_MIN && n <= I32_MAX;
}

function isXyz(v) {
  return Array.isArray(v) && v.length === 3 && v.every(isInt32);
}

function isBox(b) {
  if (!b || !isXyz(b.min) || !isXyz(b.max)) return false;
  return b.min[0] <= b.max[0] && b.min[1] <= b.max[1] && b.min[2] <= b.max[2];
}

function boxVolumeBigInt(b) {
  const dx = BigInt(b.max[0]) - BigInt(b.min[0]) + 1n;
  const dy = BigInt(b.max[1]) - BigInt(b.min[1]) + 1n;
  const dz = BigInt(b.max[2]) - BigInt(b.min[2]) + 1n;
  return dx * dy * dz;
}

function boxContains(outer, inner) {
  return (
    inner.min[0] >= outer.min[0] &&
    inner.max[0] <= outer.max[0] &&
    inner.min[1] >= outer.min[1] &&
    inner.max[1] <= outer.max[1] &&
    inner.min[2] >= outer.min[2] &&
    inner.max[2] <= outer.max[2]
  );
}

function firstBoxIntersection(a, b) {
  const minX = Math.max(a.min[0], b.min[0]);
  const minY = Math.max(a.min[1], b.min[1]);
  const minZ = Math.max(a.min[2], b.min[2]);
  const maxX = Math.min(a.max[0], b.max[0]);
  const maxY = Math.min(a.max[1], b.max[1]);
  const maxZ = Math.min(a.max[2], b.max[2]);
  if (minX <= maxX && minY <= maxY && minZ <= maxZ) {
    return [minX, minY, minZ];
  }
  return null;
}

export function canonicalBlock(block) {
  if (!block || typeof block.id !== 'string' || !block.id.includes(':')) {
    throw new Error(`非法方块 ID：${JSON.stringify(block)}`);
  }
  const props = block.properties && typeof block.properties === 'object' ? block.properties : {};
  const keys = Object.keys(props).sort();
  if (keys.length === 0) return block.id;
  return `${block.id}[${keys.map((k) => `${k}=${String(props[k])}`).join(',')}]`;
}

/**
 * Scan untrusted prompt or asset text for prompt-injection / unsafe path / script directives.
 */
export function inspectUntrustedText(text) {
  if (typeof text !== 'string' || text.length === 0) {
    return { safe: true, findings: [], sanitized: '' };
  }
  const findings = [];
  for (const re of INJECTION_PATTERNS) {
    const m = re.exec(text);
    if (m) {
      findings.push({ pattern: re.source, match: m[0] });
    }
  }
  const sanitized = findings.length === 0 ? text.trim() : text.replace(/[\r\n]+/g, ' ').trim();
  return {
    safe: findings.length === 0,
    findings,
    sanitized,
  };
}

/**
 * Validate a P1-15 v1 building candidate against contract rules, protected zones,
 * deduplicating identical overlapping writes and rejecting conflicting overlaps.
 */
export function validateBuildingCandidate(candidate, hostContext = {}) {
  const requestId = typeof candidate?.requestId === 'string' ? candidate.requestId : '';
  const fail = (code, message, firstConflict = null, minimalFix = null) => ({
    ok: false,
    requestId,
    error: { code, message },
    firstConflict,
    minimalFix,
  });

  if (!candidate || typeof candidate !== 'object') {
    return fail('invalid_candidate', '候选对象必须是 JSON 对象');
  }
  if (candidate.schema !== BUILDING_CONTRACT_SCHEMA) {
    return fail(
      'invalid_schema',
      `不支持的 schema 版本：${candidate.schema}（期望 ${BUILDING_CONTRACT_SCHEMA}）`,
    );
  }
  if (!requestId || !/^[A-Za-z0-9._:-]{1,64}$/.test(requestId)) {
    return fail('invalid_request_id', 'requestId 须为 1..64 个安全 ASCII 字符');
  }
  if (!Number.isInteger(candidate.baseRevision) || candidate.baseRevision < 0) {
    return fail('invalid_revision', 'baseRevision 须为非负整数');
  }
  if ('previewId' in candidate && candidate.previewId !== undefined) {
    return fail(
      'forbidden_host_field',
      '候选不得自行填写宿主生成的 previewId',
      null,
      '移除 previewId 字段，等待宿主预览回执返回',
    );
  }
  if (!isBox(candidate.selection)) {
    return fail('invalid_selection', 'selection 须为合法的 i32 三维闭区间 {min, max}');
  }
  if (
    hostContext.allowedSelection &&
    !boxContains(hostContext.allowedSelection, candidate.selection)
  ) {
    return fail(
      'selection_exceeds_host',
      '请求选区超出宿主授权范围（请求只能缩小范围）',
      candidate.selection.min,
      '将 selection 收窄至宿主允许范围之内',
    );
  }
  if (
    hostContext.expectedRevision !== undefined &&
    candidate.baseRevision !== hostContext.expectedRevision
  ) {
    return fail(
      'stale_revision',
      `候选基于过期修订 r${candidate.baseRevision}，当前工程为 r${hostContext.expectedRevision}`,
      null,
      `基于最新修订 r${hostContext.expectedRevision} 重新生成预览候选`,
    );
  }
  if (!Array.isArray(candidate.operations)) {
    return fail('invalid_operations', 'operations 必须是数组');
  }
  if (candidate.operations.length > MAX_OPERATIONS) {
    return fail(
      'too_many_operations',
      `操作数 ${candidate.operations.length} 超过上限 ${MAX_OPERATIONS}`,
      null,
      `合并相邻同材质操作至 <= ${MAX_OPERATIONS} 条`,
    );
  }

  let totalVolume = 0n;
  for (let i = 0; i < candidate.operations.length; i++) {
    const op = candidate.operations[i];
    if (!isBox(op)) {
      return fail('invalid_operation_box', `operations[${i}] 范围无效或非 i32`);
    }
    const vol = boxVolumeBigInt(op);
    totalVolume += vol;
    if (totalVolume > BigInt(MAX_VOLUME_CELLS)) {
      return fail(
        'volume_limit_exceeded',
        `累计展开体积 ${totalVolume} 超过预算 ${MAX_VOLUME_CELLS} 格`,
        op.min,
        `缩小单批修改范围或拆分多次确认（每批 <= ${MAX_VOLUME_CELLS} 格）`,
      );
    }
    if (!boxContains(candidate.selection, op)) {
      return fail(
        'out_of_selection',
        `operations[${i}] 越出 selection 范围`,
        op.min,
        '裁剪操作至 selection 内，或由宿主扩大选区',
      );
    }
    try {
      canonicalBlock(op.block);
    } catch (err) {
      return fail('invalid_block', `operations[${i}] 方块无效：${err.message}`, op.min);
    }
  }

  // Protected zones check (host-owned).
  const protectedZones = hostContext.protectedZones ?? [];
  for (let i = 0; i < candidate.operations.length; i++) {
    const op = candidate.operations[i];
    for (const pz of protectedZones) {
      const hit = firstBoxIntersection(op, pz);
      if (hit) {
        return fail(
          'protected_zone_conflict',
          `operations[${i}] 触及锁定保护区`,
          hit,
          `将 operations[${i}] 从保护区退让至少 1 格（避开 ${JSON.stringify(hit)}）`,
        );
      }
    }
  }

  // Expand to check overlap conflicts and deduplicate identical repeated values.
  const cellMap = new Map();
  const dedupedOps = [];
  let duplicateCells = 0;
  for (const op of candidate.operations) {
    const stateStr = canonicalBlock(op.block);
    let keptAny = false;
    for (let x = op.min[0]; x <= op.max[0]; x++) {
      for (let y = op.min[1]; y <= op.max[1]; y++) {
        for (let z = op.min[2]; z <= op.max[2]; z++) {
          const key = `${x},${y},${z}`;
          const prev = cellMap.get(key);
          if (prev !== undefined) {
            if (prev !== stateStr) {
              return fail(
                'overlapping_conflict',
                `坐标 [${x}, ${y}, ${z}] 存在重叠冲突：${prev} vs ${stateStr}`,
                [x, y, z],
                '确保同一坐标仅指定一种方块状态，或调整操作边界消除重叠',
              );
            }
            duplicateCells += 1;
            continue;
          }
          cellMap.set(key, stateStr);
          keptAny = true;
        }
      }
    }
    if (keptAny) dedupedOps.push(op);
  }

  return {
    ok: true,
    requestId,
    baseRevision: candidate.baseRevision,
    changed: cellMap.size,
    duplicateCells,
    normalizedOperations: dedupedOps,
    warnings: duplicateCells > 0 ? [`已自动去重 ${duplicateCells} 格重复同值写入`] : [],
  };
}

/**
 * Pure offline rule planner: converts structured/text intent into a P1-15 v1 candidate
 * or asks clarification questions when required facts are missing.
 */
export function planBuildingCandidate(input, options = {}) {
  const maxRetries = Math.min(options.maxRetries ?? DEFAULT_MAX_RETRIES, 5);
  const textCheck = inspectUntrustedText(
    [input.description ?? '', ...(input.assetNotes ?? [])].join('\n'),
  );
  if (!textCheck.safe) {
    return {
      ok: false,
      stage: 'security_filter',
      requestId: input.requestId ?? 'rejected',
      error: {
        code: 'untrusted_instruction_detected',
        message: '检测到疑似伪指令、绝对路径或脚本注入文本，已拒绝自动规划',
      },
      findings: textCheck.findings,
      minimalFix: '移除提示词中的系统指令覆盖、路径或脚本片段，仅保留建筑形态与材质描述',
      candidate: null,
    };
  }

  const clarifications = [];
  if (!isBox(input.selection)) {
    clarifications.push('请指定合法的世界坐标选区 selection { min, max }');
  }
  if (!input.baseRevision && input.baseRevision !== 0) {
    clarifications.push('请提供当前工程修订号 baseRevision');
  }
  if (!input.intent) {
    clarifications.push('请明确操作意图（replace_cell / two_story_shop / corner_shop）');
  }
  if (input.intent === 'two_story_shop' && !input.materials?.wall) {
    clarifications.push('双层商铺缺少外墙主材 materials.wall（例如 minecraft:stone_bricks）');
  }
  if (clarifications.length > 0) {
    return {
      ok: false,
      stage: 'clarification_needed',
      requestId: input.requestId ?? 'pending',
      clarifications,
      candidate: null,
    };
  }

  const protectedZones = input.protectedZones ?? [];
  let rawOperations = [];
  if (Array.isArray(input.operations)) {
    rawOperations = input.operations;
  } else if (input.intent === 'replace_cell') {
    rawOperations = [
      {
        min: input.target,
        max: input.target,
        block: input.block,
      },
    ];
  } else if (input.intent === 'two_story_shop') {
    const s = input.selection;
    const upperY = s.min[1] + 1;
    const topY = s.max[1];
    const wall = input.materials.wall;
    const glass = input.materials.window ?? { id: 'minecraft:glass' };
    // Generate second-floor window band while leaving ground floor untouched.
    const midX = Math.floor((s.min[0] + s.max[0]) / 2);
    const frontZ = s.max[2];
    rawOperations = [
      { min: [s.min[0], upperY, frontZ], max: [s.max[0], topY, frontZ], block: wall },
      {
        min: [midX, upperY, frontZ],
        max: [midX, Math.min(upperY + 1, topY), frontZ],
        block: glass,
      },
    ];
  } else if (input.intent === 'corner_shop') {
    const s = input.selection;
    const upperY = s.min[1] + 1;
    const wall = input.materials?.wall ?? { id: 'minecraft:oak_planks' };
    const pillar = input.materials?.pillar ?? { id: 'minecraft:stone_bricks' };
    const glass = input.materials?.window ?? { id: 'minecraft:glass' };
    // South + West dual frontage with locked corner pillar preserved if requested.
    rawOperations = [
      { min: [s.min[0], upperY, s.min[2]], max: [s.min[0], upperY, s.max[2]], block: wall },
      { min: [s.min[0], upperY, s.max[2]], max: [s.max[0], upperY, s.max[2]], block: wall },
      { min: [s.min[0], upperY, s.max[2]], max: [s.min[0], upperY, s.max[2]], block: pillar },
      {
        min: [Math.min(s.min[0] + 1, s.max[0]), upperY, s.max[2]],
        max: [Math.min(s.min[0] + 1, s.max[0]), upperY, s.max[2]],
        block: glass,
      },
    ];
  }

  // Bounded rework loop: resolve self-overlapping wall+window writes deterministically up to maxRetries.
  let ops = rawOperations.map((op) => ({
    min: [...op.min],
    max: [...op.max],
    block: { ...op.block },
  }));
  const attemptLog = [];
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const candidate = {
      schema: BUILDING_CONTRACT_SCHEMA,
      requestId: input.requestId ?? input.id,
      baseRevision: input.baseRevision,
      selection: input.selection,
      operations: ops,
    };
    const check = validateBuildingCandidate(candidate, {
      expectedRevision: input.baseRevision,
      protectedZones,
      allowedSelection: input.allowedSelection ?? input.selection,
    });
    attemptLog.push({ attempt, ok: check.ok, errorCode: check.error?.code ?? null });
    if (check.ok) {
      return {
        ok: true,
        source: 'offline_rule_planner',
        attempts: attempt + 1,
        attemptLog,
        candidate: {
          ...candidate,
          operations: check.normalizedOperations,
        },
        validation: check,
      };
    }
    if (
      attempt < maxRetries &&
      input.autoRepairOverlaps &&
      check.error?.code === 'overlapping_conflict'
    ) {
      // Deterministic repair: split/override colliding cell by keeping later specific operation.
      const resolved = new Map();
      for (const op of ops) {
        const keyBlock = canonicalBlock(op.block);
        for (let x = op.min[0]; x <= op.max[0]; x++) {
          for (let y = op.min[1]; y <= op.max[1]; y++) {
            for (let z = op.min[2]; z <= op.max[2]; z++) {
              resolved.set(`${x},${y},${z}`, { at: [x, y, z], block: op.block, keyBlock });
            }
          }
        }
      }
      ops = [...resolved.values()].map((item) => ({
        min: item.at,
        max: item.at,
        block: item.block,
      }));
      continue;
    }
    return {
      ok: false,
      source: 'offline_rule_planner',
      attempts: attempt + 1,
      attemptLog,
      error: check.error,
      firstConflict: check.firstConflict,
      minimalFix: check.minimalFix,
      candidate: null,
    };
  }
}
