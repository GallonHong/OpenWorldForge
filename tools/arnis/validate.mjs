// Strict CLI argument, bbox, path safety, budget, and OSM/Overpass input validation.
// Zero third-party dependencies (Node 24 stdlib only).
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, normalize, resolve } from 'node:path';

export const ALLOWED_MODES = Object.freeze([
  'geo-only',
  'geo-terrain',
  'terrain-only',
  'blueprint',
]);
export const ALLOWED_PROJECTIONS = Object.freeze(['local', 'web_mercator']);
export const ALLOWED_FORMATS = Object.freeze(['java', 'bedrock']);

export const DEFAULT_BUDGET = Object.freeze({
  maxWidthM: 1024,
  maxHeightM: 1024,
  maxAreaM2: 1024 * 1024,
  maxEstimatedBlocks: 1_500_000,
  maxOsmBytes: 64 * 1024 * 1024,
});

const EARTH_RADIUS_M = 6_371_008.8;

const PLAYER_SAVE_PATTERNS = [
  /[/\\]\.minecraft[/\\]saves(?:[/\\]|$)/i,
  /[/\\]Application Support[/\\]minecraft[/\\]saves(?:[/\\]|$)/i,
  /[/\\]AppData[/\\]Roaming[/\\]\.minecraft[/\\]saves(?:[/\\]|$)/i,
  /[/\\]com\.mojang[/\\]minecraftWorlds(?:[/\\]|$)/i,
  /[/\\]games[/\\]com\.mojang[/\\]minecraftWorlds(?:[/\\]|$)/i,
];

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function finiteNumber(raw, label) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) throw new Error(`${label} 必须是有限数值`);
    return raw;
  }
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error(`${label} 不能为空`);
  }
  const n = Number(raw.trim());
  if (!Number.isFinite(n)) throw new Error(`${label} 不是合法数值：${raw}`);
  return n;
}

/**
 * Parse and validate Arnis-ordered bbox: min_lat,min_lng,max_lat,max_lng.
 */
export function parseBbox(raw) {
  if (typeof raw !== 'string') {
    throw new Error('bbox 必须为字符串 "min_lat,min_lng,max_lat,max_lng"');
  }
  const parts = raw.split(',').map((s) => s.trim());
  if (parts.length !== 4) {
    throw new Error(
      `bbox 须包含 4 个逗号分隔数值（min_lat,min_lng,max_lat,max_lng），收到 ${parts.length} 项`,
    );
  }
  const [minLat, minLng, maxLat, maxLng] = parts.map((v, i) =>
    finiteNumber(v, ['min_lat', 'min_lng', 'max_lat', 'max_lng'][i]),
  );
  if (Math.abs(minLat) > 85 || Math.abs(maxLat) > 85) {
    throw new Error('纬度须位于 [-85, 85] 范围内（Web Mercator 边界）');
  }
  if (Math.abs(minLng) > 180 || Math.abs(maxLng) > 180) {
    throw new Error('经度须位于 [-180, 180] 范围内');
  }
  if (minLat >= maxLat) {
    throw new Error(`bbox 纬度无序：min_lat (${minLat}) 必须小于 max_lat (${maxLat})`);
  }
  if (minLng >= maxLng) {
    throw new Error(`bbox 经度无序：min_lng (${minLng}) 必须小于 max_lng (${maxLng})`);
  }
  return {
    minLat,
    minLng,
    maxLat,
    maxLng,
    order: 'min_lat,min_lng,max_lat,max_lng',
    arnisArg: `${minLat},${minLng},${maxLat},${maxLng}`,
  };
}

export function measureBboxMeters(bbox) {
  const meanLatRad = ((bbox.minLat + bbox.maxLat) / 2) * (Math.PI / 180);
  const dLatRad = (bbox.maxLat - bbox.minLat) * (Math.PI / 180);
  const dLngRad = (bbox.maxLng - bbox.minLng) * (Math.PI / 180);
  const heightM = EARTH_RADIUS_M * dLatRad;
  const widthM = EARTH_RADIUS_M * dLngRad * Math.cos(meanLatRad);
  const areaM2 = widthM * heightM;
  return {
    widthM: Number(widthM.toFixed(2)),
    heightM: Number(heightM.toFixed(2)),
    areaM2: Number(areaM2.toFixed(2)),
  };
}

export function validateBudget(bbox, scale, budget = DEFAULT_BUDGET) {
  if (!Number.isFinite(scale) || scale < 0.1 || scale > 10) {
    throw new Error(`scale 须为 [0.1, 10] 之间的有限数值，收到：${scale}`);
  }
  const dims = measureBboxMeters(bbox);
  if (dims.widthM > budget.maxWidthM || dims.heightM > budget.maxHeightM) {
    throw new Error(
      `范围过大（${dims.widthM}×${dims.heightM} m），超过单边上限 ${budget.maxWidthM}×${budget.maxHeightM} m`,
    );
  }
  if (dims.areaM2 > budget.maxAreaM2) {
    throw new Error(`面积过大（${dims.areaM2} m²），超过上限 ${budget.maxAreaM2} m²`);
  }
  const estimatedBlocksX = Math.max(1, Math.ceil(dims.widthM * scale));
  const estimatedBlocksZ = Math.max(1, Math.ceil(dims.heightM * scale));
  const estimatedFootprint = estimatedBlocksX * estimatedBlocksZ;
  if (estimatedFootprint > budget.maxEstimatedBlocks) {
    throw new Error(
      `估算占地 ${estimatedFootprint} 格超过预算 ${budget.maxEstimatedBlocks} 格（scale=${scale}）`,
    );
  }
  return {
    ...dims,
    scale,
    estimatedBlocksX,
    estimatedBlocksZ,
    estimatedFootprint,
  };
}

export function assertSafePath(rawPath, label = 'path', { allowRelative = true } = {}) {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') {
    throw new Error(`${label} 不能为空`);
  }
  if (rawPath.includes('\0')) {
    throw new Error(`${label} 包含非法 NUL 字节`);
  }
  const segments = rawPath.split(/[/\\]+/);
  if (segments.includes('..')) {
    throw new Error(`${label} 不允许包含路径穿越片段 ".."：${rawPath}`);
  }
  if (!allowRelative && !isAbsolute(rawPath)) {
    throw new Error(`${label} 必须为绝对路径：${rawPath}`);
  }
  const normalized = normalize(resolve(rawPath));
  return normalized;
}

export function assertSafeOutputPath(
  rawPath,
  { allowEmptyDir = true, forbidExisting = true } = {},
) {
  const target = assertSafePath(rawPath, '输出路径');
  for (const pattern of PLAYER_SAVE_PATTERNS) {
    if (pattern.test(target)) {
      throw new Error(`拒绝写入玩家 Minecraft 存档目录：${target}`);
    }
  }
  if (forbidExisting && existsSync(target)) {
    const stat = statSync(target);
    if (stat.isDirectory()) {
      const entries = readdirSync(target);
      if (!allowEmptyDir || entries.length > 0) {
        throw new Error(`拒绝覆盖已有非空输出目录：${target}`);
      }
    } else {
      throw new Error(`拒绝覆盖已有文件：${target}`);
    }
  }
  return target;
}

export function assertSafeWorldName(name) {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new Error('worldName 不能为空');
  }
  if (
    name.includes('\0') ||
    /[/\\:]/.test(name) ||
    name === '.' ||
    name === '..' ||
    name.includes('..')
  ) {
    throw new Error(`worldName 包含非法路径字符：${name}`);
  }
  if (name.length > 64) {
    throw new Error('worldName 长度不能超过 64 字符');
  }
  return name.trim();
}

export function validateMode(mode) {
  if (!ALLOWED_MODES.includes(mode)) {
    throw new Error(`不支持的生成模式：${mode}（可选：${ALLOWED_MODES.join(', ')}）`);
  }
  return mode;
}

export function validateProjection(projection) {
  if (!ALLOWED_PROJECTIONS.includes(projection)) {
    throw new Error(`不支持的投影：${projection}（可选：${ALLOWED_PROJECTIONS.join(', ')}）`);
  }
  return projection;
}

export function validateFormat(format) {
  if (!ALLOWED_FORMATS.includes(format)) {
    throw new Error(`不支持的输出格式：${format}（可选：${ALLOWED_FORMATS.join(', ')}）`);
  }
  return format;
}

export function validateGroundLevel(raw) {
  const n = finiteNumber(raw, 'groundLevel');
  if (!Number.isInteger(n) || n < -64 || n > 256) {
    throw new Error(`groundLevel 须为 [-64, 256] 之间的整数，收到：${raw}`);
  }
  return n;
}

export function validateTimeoutMs(raw) {
  const n = finiteNumber(raw, 'timeoutMs');
  if (!Number.isInteger(n) || n < 1000 || n > 30 * 60 * 1000) {
    throw new Error(`timeoutMs 须为 1000..1800000 之间的整数毫秒数，收到：${raw}`);
  }
  return n;
}

/**
 * Parse CLI argv using a strict allowlist of flags; rejects unknown flags.
 */
export function parseStrictArgs(argv, schema) {
  const values = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!token.startsWith('--')) {
      if (token.startsWith('-') && token.length > 1) {
        throw new Error(`不支持的短参数或未知参数：${token}`);
      }
      positionals.push(token);
      continue;
    }
    const eq = token.indexOf('=');
    const flag = eq >= 0 ? token.slice(0, eq) : token;
    const inlineVal = eq >= 0 ? token.slice(eq + 1) : undefined;
    const spec = schema[flag];
    if (!spec) {
      throw new Error(`未知参数：${flag}`);
    }
    if (spec.type === 'boolean') {
      if (inlineVal !== undefined) {
        if (inlineVal === 'true') values[spec.key] = true;
        else if (inlineVal === 'false') values[spec.key] = false;
        else throw new Error(`布尔参数 ${flag} 值无效：${inlineVal}`);
      } else {
        values[spec.key] = true;
      }
    } else {
      const val = inlineVal !== undefined ? inlineVal : argv[++i];
      if (val === undefined || (inlineVal === undefined && val.startsWith('--'))) {
        throw new Error(`参数 ${flag} 缺少值`);
      }
      values[spec.key] = val;
    }
  }
  return { values, positionals };
}

function unescapeXmlAttr(s) {
  return s
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

function parseXmlAttrs(attrString) {
  const attrs = {};
  const re = /([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrString)) !== null) {
    attrs[m[1]] = unescapeXmlAttr(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

function recordTagStats(tags, stats) {
  if (!tags || typeof tags !== 'object') return;
  if (tags.waterway || tags.natural === 'water') stats.water += 1;
  if (tags.bridge === 'yes' || tags.man_made === 'bridge') stats.bridges += 1;
  if (tags.highway) stats.roads += 1;
  if (tags.building || tags['building:part']) stats.buildings += 1;
  if (tags.wikidata) stats.wikidata.push(String(tags.wikidata));
  if (tags['3dmr']) stats.threeDmrIds.push(String(tags['3dmr']));
}

function updateBounds(bounds, lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
  bounds.minLat = Math.min(bounds.minLat, lat);
  bounds.maxLat = Math.max(bounds.maxLat, lat);
  bounds.minLng = Math.min(bounds.minLng, lon);
  bounds.maxLng = Math.max(bounds.maxLng, lon);
}

/**
 * Inspect a local .osm XML or Overpass JSON file without executing anything.
 * Never trusts file contents as output paths or commands.
 */
export function inspectOsmFile(rawPath, { maxBytes = DEFAULT_BUDGET.maxOsmBytes } = {}) {
  const filePath = assertSafePath(rawPath, '输入 OSM 文件');
  if (!existsSync(filePath)) {
    throw new Error(`输入文件不存在：${filePath}`);
  }
  const stat = statSync(filePath);
  if (!stat.isFile()) {
    throw new Error(`输入路径不是普通文件：${filePath}`);
  }
  if (stat.size === 0 || stat.size > maxBytes) {
    throw new Error(`输入文件大小须在 1..${maxBytes} 字节之间，实际为 ${stat.size}`);
  }
  const bytes = readFileSync(filePath);
  const sha256 = sha256Hex(bytes);
  const text = bytes.toString('utf8').trimStart();
  const stats = {
    nodes: 0,
    ways: 0,
    relations: 0,
    water: 0,
    bridges: 0,
    roads: 0,
    buildings: 0,
    wikidata: [],
    threeDmrIds: [],
    wayIds: [],
  };
  const derivedBounds = {
    minLat: Infinity,
    minLng: Infinity,
    maxLat: -Infinity,
    maxLng: -Infinity,
  };
  let declaredBounds = null;
  let kind;

  if (text.startsWith('{')) {
    kind = 'overpass-json';
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(`Overpass JSON 解析失败：${err.message}`);
    }
    if (!parsed || !Array.isArray(parsed.elements)) {
      throw new Error('Overpass JSON 缺少 elements 数组');
    }
    if (parsed.bounds && typeof parsed.bounds === 'object') {
      const b = parsed.bounds;
      if (
        Number.isFinite(b.minlat) &&
        Number.isFinite(b.minlon) &&
        Number.isFinite(b.maxlat) &&
        Number.isFinite(b.maxlon)
      ) {
        declaredBounds = parseBbox(`${b.minlat},${b.minlon},${b.maxlat},${b.maxlon}`);
      }
    }
    for (const el of parsed.elements) {
      if (!el || typeof el !== 'object') continue;
      if (el.type === 'node') {
        stats.nodes += 1;
        updateBounds(derivedBounds, Number(el.lat), Number(el.lon));
      } else if (el.type === 'way') {
        stats.ways += 1;
        if (el.id !== undefined) stats.wayIds.push(Number(el.id));
        if (Array.isArray(el.geometry)) {
          for (const g of el.geometry) updateBounds(derivedBounds, Number(g?.lat), Number(g?.lon));
        }
      } else if (el.type === 'relation') {
        stats.relations += 1;
      }
      recordTagStats(el.tags, stats);
    }
  } else if (text.startsWith('<?xml') || text.startsWith('<osm')) {
    kind = 'osm-xml';
    if (!/<osm[\s>]/.test(text)) {
      throw new Error('XML 文件缺少 <osm> 根节点');
    }
    const boundsMatch = /<bounds\b([^>]*?)\/?>/.exec(text);
    if (boundsMatch) {
      const a = parseXmlAttrs(boundsMatch[1]);
      if (
        a.minlat !== undefined &&
        a.minlon !== undefined &&
        a.maxlat !== undefined &&
        a.maxlon !== undefined
      ) {
        declaredBounds = parseBbox(`${a.minlat},${a.minlon},${a.maxlat},${a.maxlon}`);
      }
    }
    const nodeRe = /<node\b([^>]*?)(?:\/>|>([\s\S]*?)<\/node>)/g;
    let m;
    while ((m = nodeRe.exec(text)) !== null) {
      stats.nodes += 1;
      const a = parseXmlAttrs(m[1]);
      updateBounds(derivedBounds, Number(a.lat), Number(a.lon));
      if (m[2]) {
        const tags = {};
        const tagRe = /<tag\b([^>]*?)\/?>/g;
        let t;
        while ((t = tagRe.exec(m[2])) !== null) {
          const ta = parseXmlAttrs(t[1]);
          if (ta.k) tags[ta.k] = ta.v ?? '';
        }
        recordTagStats(tags, stats);
      }
    }
    const wayRe = /<way\b([^>]*?)>([\s\S]*?)<\/way>/g;
    while ((m = wayRe.exec(text)) !== null) {
      stats.ways += 1;
      const a = parseXmlAttrs(m[1]);
      if (a.id !== undefined) stats.wayIds.push(Number(a.id));
      const tags = {};
      const tagRe = /<tag\b([^>]*?)\/?>/g;
      let t;
      while ((t = tagRe.exec(m[2])) !== null) {
        const ta = parseXmlAttrs(t[1]);
        if (ta.k) tags[ta.k] = ta.v ?? '';
      }
      recordTagStats(tags, stats);
    }
    const relRe = /<relation\b([^>]*?)>([\s\S]*?)<\/relation>/g;
    while ((m = relRe.exec(text)) !== null) {
      stats.relations += 1;
      const tags = {};
      const tagRe = /<tag\b([^>]*?)\/?>/g;
      let t;
      while ((t = tagRe.exec(m[2])) !== null) {
        const ta = parseXmlAttrs(t[1]);
        if (ta.k) tags[ta.k] = ta.v ?? '';
      }
      recordTagStats(tags, stats);
    }
  } else {
    throw new Error('仅支持 .osm XML 或 Overpass JSON 文件');
  }

  let effectiveBounds = declaredBounds;
  if (!effectiveBounds && Number.isFinite(derivedBounds.minLat)) {
    effectiveBounds = parseBbox(
      `${derivedBounds.minLat},${derivedBounds.minLng},${derivedBounds.maxLat},${derivedBounds.maxLng}`,
    );
  }
  stats.wikidata = [...new Set(stats.wikidata)].sort();
  stats.threeDmrIds = [...new Set(stats.threeDmrIds)].sort();
  stats.wayIds = [...new Set(stats.wayIds)].sort((a, b) => a - b);

  return {
    filePath,
    kind,
    bytes: stat.size,
    sha256,
    declaredBounds,
    derivedBounds: effectiveBounds,
    stats,
  };
}
