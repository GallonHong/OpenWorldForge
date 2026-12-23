// Standalone Node 24 CLI for P1-14 Arnis real-geography input workflow.
// Default subcommand is read-only `plan`. Actual execution requires explicit `--execute`.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { auditTowerBridgeProfiles } from './bridge-audit.mjs';
import { CONTRACT_SAMPLE, validateTerrainColumns } from './columns.mjs';
import { diffBlockSnapshots, sanitizeManifest } from './diff.mjs';
import { createPlan, executePlan, probeBinary } from './runner.mjs';
import { buildSyntheticRiverSample, buildTowerBridgeOfflineSample } from './sample.mjs';
import { ARNIS_UPSTREAM, assessTowerBridge, TOWER_BRIDGE_SPEC } from './upstream.mjs';
import { assertSafeOutputPath, assertSafePath, parseStrictArgs, sha256Hex } from './validate.mjs';
import { verifyOutputTarget } from './verify.mjs';

const HELP = `OpenWorldForge Arnis CLI (P1-14, Node 24 stdlib)

用法:
  node tools/arnis/cli.mjs plan [选项]       只读校验并输出执行计划 JSON（默认）
  node tools/arnis/cli.mjs sample [选项]     生成确定性原创离线 .osm / Overpass JSON 样本
  node tools/arnis/cli.mjs run [选项]        运行外部 Arnis（必须显式传 --execute）
  node tools/arnis/cli.mjs verify <路径>     核验 Java 世界目录、Bedrock .mcworld 或地形列 JSON
  node tools/arnis/cli.mjs bridge-audit <路径>  抽查固定塔桥 445×450 的 Java 世界、基岩 .mcworld 或快照 JSON
  node tools/arnis/cli.mjs diff <之前> <之后>   比较两份世界或方块快照
  node tools/arnis/cli.mjs probe --bin <路径> 探测 Arnis 版本与参数能力

常用选项:
  --input <file>          本地 .osm XML 或 Overpass JSON 文件
  --bbox <s,w,n,e>        min_lat,min_lng,max_lat,max_lng（有序）
  --output-dir <dir>      输出目录（拒绝覆盖已有非空目录与玩家存档）
  --world-name <name>     世界名称（默认 owf-arnis-sample）
  --format <java|bedrock> 输出格式（默认 java）
  --mode <mode>           geo-only | geo-terrain | terrain-only | blueprint
  --projection <proj>     local | web_mercator
  --scale <num>           比例 0.1..10（默认 1）
  --ground-level <int>    基准 Y -64..256（默认 -62）
  --preset <name>         tower-bridge（加载塔桥参考规格与 1m/768m 范围）
  --eval-768              配合 --preset tower-bridge 使用 768x768 评估范围
  --offline               离线模式（默认开启，传 --offline=false 可关闭）
  --no-3d                 禁用 3D 模型加载（默认开启禁用）
  --bin <path>            外部 Arnis 可执行文件路径
  --execute               显式允许启动外部 Arnis 进程
  --timeout-ms <ms>       超时毫秒数（1000..1800000）
  --manifest-out <file>   写入机器可读清单 JSON（拒绝覆盖）
  --canonical-digest      verify 时按坐标、图层和方块状态计算摘要
  --extract-columns       Java 回读时提取 P1-14 地形列样本
  --json-format           sample 子命令输出 Overpass JSON（默认 .osm XML）
`;

const COMMON_SCHEMA = {
  '--help': { key: 'help', type: 'boolean' },
  '--input': { key: 'input', type: 'string' },
  '--bbox': { key: 'bbox', type: 'string' },
  '--output-dir': { key: 'outputDir', type: 'string' },
  '--world-name': { key: 'worldName', type: 'string' },
  '--format': { key: 'format', type: 'string' },
  '--mode': { key: 'mode', type: 'string' },
  '--projection': { key: 'projection', type: 'string' },
  '--scale': { key: 'scale', type: 'string' },
  '--ground-level': { key: 'groundLevel', type: 'string' },
  '--preset': { key: 'preset', type: 'string' },
  '--eval-768': { key: 'eval768', type: 'boolean' },
  '--offline': { key: 'offline', type: 'boolean' },
  '--no-3d': { key: 'no3d', type: 'boolean' },
  '--bin': { key: 'bin', type: 'string' },
  '--execute': { key: 'execute', type: 'boolean' },
  '--timeout-ms': { key: 'timeoutMs', type: 'string' },
  '--manifest-out': { key: 'manifestOut', type: 'string' },
  '--canonical-digest': { key: 'canonicalDigest', type: 'boolean' },
  '--extract-columns': { key: 'extractColumns', type: 'boolean' },
  '--out': { key: 'out', type: 'string' },
  '--json-format': { key: 'jsonFormat', type: 'boolean' },
  '--columns': { key: 'columns', type: 'boolean' },
};

function writeNewFile(rawPath, content) {
  const target = assertSafeOutputPath(rawPath, { allowEmptyDir: false, forbidExisting: true });
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, 'utf8');
  return target;
}

function buildPlanOptions(values) {
  let bbox = values.bbox;
  if (!bbox && values.preset === 'tower-bridge') {
    const b = values.eval768 ? TOWER_BRIDGE_SPEC.eval768Bbox : TOWER_BRIDGE_SPEC.smallBbox;
    bbox = `${b.minLat},${b.minLng},${b.maxLat},${b.maxLng}`;
  }
  return {
    inputFile: values.input,
    bbox,
    outputDir: values.outputDir,
    worldName: values.worldName,
    format: values.format,
    mode: values.mode,
    projection: values.projection,
    scale: values.scale !== undefined ? Number(values.scale) : 1,
    groundLevel: values.groundLevel !== undefined ? Number(values.groundLevel) : -62,
    timeoutMs: values.timeoutMs !== undefined ? Number(values.timeoutMs) : 180_000,
    preset: values.preset,
    offline: values.offline ?? true,
    use3d: values.no3d === undefined ? false : !values.no3d,
  };
}

async function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.length === 0 || rawArgs[0] === '--help' || rawArgs[0] === '-h') {
    console.log(HELP);
    return;
  }

  const sub = rawArgs[0].startsWith('--') ? 'plan' : rawArgs[0];
  const rest = rawArgs[0].startsWith('--') ? rawArgs : rawArgs.slice(1);
  const { values, positionals } = parseStrictArgs(rest, COMMON_SCHEMA);
  if (values.help) {
    console.log(HELP);
    return;
  }

  if (sub === 'sample') {
    const fmt = values.jsonFormat ? 'json' : 'osm';
    const sample =
      values.preset === 'tower-bridge'
        ? buildTowerBridgeOfflineSample(fmt)
        : buildSyntheticRiverSample(fmt);
    const digest = sha256Hex(sample.content);
    if (values.out) {
      const target = writeNewFile(values.out, sample.content);
      console.log(
        JSON.stringify(
          {
            ok: true,
            name: sample.name,
            format: sample.format,
            bboxArg: sample.bboxArg,
            out: target,
            bytes: Buffer.byteLength(sample.content, 'utf8'),
            sha256: digest,
          },
          null,
          2,
        ),
      );
    } else {
      process.stdout.write(sample.content);
    }
    return;
  }

  if (sub === 'probe') {
    if (!values.bin) throw new Error('probe 子命令需要 --bin <arnis-executable>');
    const res = await probeBinary(values.bin);
    console.log(JSON.stringify({ upstream: ARNIS_UPSTREAM.commit, ...res }, null, 2));
    if (!res.available) process.exitCode = 1;
    return;
  }

  if (sub === 'plan') {
    const plan = createPlan(buildPlanOptions(values));
    if (values.manifestOut) {
      writeNewFile(values.manifestOut, JSON.stringify(sanitizeManifest(plan), null, 2) + '\n');
    }
    console.log(JSON.stringify(plan, null, 2));
    return;
  }

  if (sub === 'run') {
    const plan = createPlan(buildPlanOptions(values));
    if (!values.execute) {
      console.error('拒绝执行：默认仅输出计划。若确认启动外部 Arnis，请显式添加 --execute。');
      console.log(JSON.stringify(plan, null, 2));
      process.exitCode = 2;
      return;
    }
    const result = await executePlan(plan, {
      bin: values.bin,
      execute: true,
    });
    if (values.manifestOut) {
      writeNewFile(values.manifestOut, JSON.stringify(sanitizeManifest(result), null, 2) + '\n');
    }
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (sub === 'diff') {
    if (positionals.length < 2) {
      throw new Error('diff 子命令需要两个世界或方块快照 JSON 参数');
    }
    const readSnap = async (raw) => {
      const p = assertSafePath(raw, '对比目标');
      if (!existsSync(p)) throw new Error(`目标不存在：${p}`);
      if (p.toLowerCase().endsWith('.json')) {
        const parsed = JSON.parse(readFileSync(p, 'utf8'));
        const blocks = Array.isArray(parsed) ? parsed : (parsed.blocks ?? parsed.collectedBlocks);
        if (!Array.isArray(blocks)) throw new Error('缺少方块快照');
        return { blocks, meta: parsed.meta ?? {} };
      }
      const res = await verifyOutputTarget(p, undefined, { collectBlocks: true });
      if (!res.ok) throw new Error(res.dbDecodeError ?? res.error ?? '世界回读失败');
      // level.dat contains runtime metadata. It is not a digest of the OSM input.
      return { blocks: res.collectedBlocks ?? res.blocks, meta: {} };
    };
    const [a, b] = await Promise.all([readSnap(positionals[0]), readSnap(positionals[1])]);
    const diff = diffBlockSnapshots(a.blocks, b.blocks, a.meta, b.meta);
    console.log(JSON.stringify(diff, null, 2));
    return;
  }

  if (sub === 'bridge-audit') {
    const targetArg = positionals[0];
    if (!targetArg)
      throw new Error('bridge-audit 子命令需要 Java 世界目录、基岩 .mcworld 或方块 JSON');
    const targetPath = assertSafePath(targetArg, '塔桥核验路径');
    if (!existsSync(targetPath)) throw new Error(`核验目标不存在：${targetPath}`);
    const snapshot = targetPath.toLowerCase().endsWith('.json')
      ? JSON.parse(readFileSync(targetPath, 'utf8'))
      : await verifyOutputTarget(targetPath, values.format, { collectBlocks: true });
    if (snapshot.ok === false)
      throw new Error(snapshot.dbDecodeError ?? snapshot.error ?? '世界回读失败');
    const blocks = Array.isArray(snapshot)
      ? snapshot
      : (snapshot.collectedBlocks ?? snapshot.blocks);
    if (!Array.isArray(blocks) || !blocks.length) throw new Error('没有可校验的方块');
    const report = auditTowerBridgeProfiles(blocks, {
      profile: (values.format ?? snapshot.format) === 'bedrock' ? 'bedrock-122' : 'java-entry',
    });
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (sub === 'verify') {
    const targetArg = positionals[0];
    if (values.columns && !targetArg) {
      const check = validateTerrainColumns(CONTRACT_SAMPLE);
      console.log(JSON.stringify({ sample: CONTRACT_SAMPLE, check }, null, 2));
      return;
    }
    if (!targetArg)
      throw new Error('verify 子命令需要指定目标路径（Java 世界目录 / .mcworld / 地形列 JSON）');
    const targetPath = assertSafePath(targetArg, '核验目标路径');
    if (!existsSync(targetPath)) throw new Error(`核验目标不存在：${targetPath}`);
    if (values.columns || targetPath.toLowerCase().endsWith('.json')) {
      const doc = JSON.parse(readFileSync(targetPath, 'utf8'));
      const check = validateTerrainColumns(doc);
      console.log(JSON.stringify({ ok: check.ok, file: resolve(targetPath), check }, null, 2));
      return;
    }
    const res = await verifyOutputTarget(targetPath, values.format, {
      extractColumns: Boolean(values.extractColumns),
      canonicalDigest: Boolean(values.canonicalDigest),
    });
    if (values.preset === 'tower-bridge') {
      res.landmarkReport = assessTowerBridge();
    }
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }

  throw new Error(
    `未知子命令：${sub}（支持：plan、sample、run、verify、probe、diff、bridge-audit）`,
  );
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err.message }, null, 2));
  process.exitCode = 1;
});
