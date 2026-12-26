// Standalone offline Node 24 CLI for P1-16 GLB / OBJ -> .schem voxelization.
// Reuses packages/client/src/voxel-import/index.ts via Node 24 registerHooks (same as tools/terrain/river-valley.mjs).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, extname, normalize, resolve } from 'node:path';
import { basename } from 'node:path';

registerHooks({
  resolve(id, ctx, next) {
    if (id.startsWith('.') && ctx.parentURL?.startsWith('file:')) {
      for (const suffix of ['.ts', '/index.ts']) {
        const url = new URL(id + suffix, ctx.parentURL);
        if (existsSync(url)) return next(url.href, ctx);
      }
    }
    return next(id, ctx);
  },
});

const { convertModelToSchematic, createFixtureGlb, createFixtureObj } =
  await import('../../packages/client/src/voxel-import/index.ts');
const { decodeSchematic } = await import('../../packages/client/src/archivox/index.ts');
const { planLowConfidenceRework } = await import('./building-rework.mjs');

const HELP = `OpenWorldForge 智能方块化 CLI (P1-16, Node 24, 离线零外部依赖)

用法:
  node tools/voxel-import/cli.mjs convert <input.glb|obj> --out <out.schem> [选项]
  node tools/voxel-import/cli.mjs fixture <porch|railing|cube|open-box> --format <glb|obj> --out <file>
  node tools/voxel-import/cli.mjs verify <file.schem>
  node tools/voxel-import/cli.mjs rework-plan <report.json> [--block minecraft:stone_bricks] [--protect-ground]

选项:
  --out <path>          输出路径（拒绝覆盖已有文件与路径穿越）
  --report <path>       输出 P1-16 v1 转换报告 JSON（拒绝覆盖）
  --format <glb|obj>    显式指定模型格式
  --scale <num>         每米方块数（默认 1）
  --offset <x,y,z>      世界最小角偏移（默认 0,0,0）
  --fill <auto|surface|solid>  填充模式（默认 auto）
  --style <default|harbor_stone|warm_timber>  离线风格预设
  --palette <id,id,...> 限制允许的方块 ID
  --max-cells <int>     体素总格数预算（默认 65536）
  --license <text>      记录来源与许可说明
`;

function assertSafePath(rawPath, label) {
  if (!rawPath || typeof rawPath !== 'string') throw new Error(`${label} 不能为空`);
  if (rawPath.includes('\0')) throw new Error(`${label} 包含非法 NUL 字节`);
  if (rawPath.split(/[/\\]+/).includes('..')) {
    throw new Error(`${label} 不允许路径穿越片段 ".."：${rawPath}`);
  }
  return normalize(resolve(rawPath));
}

function writeNewBytes(rawPath, data) {
  const target = assertSafePath(rawPath, '输出路径');
  if (existsSync(target)) throw new Error(`拒绝覆盖已有文件：${target}`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, data);
  return target;
}

function parseFlags(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (!tok.startsWith('--')) {
      positionals.push(tok);
      continue;
    }
    const eq = tok.indexOf('=');
    const key = eq >= 0 ? tok.slice(2, eq) : tok.slice(2);
    if (key === 'protect-ground' && eq < 0) {
      flags[key] = 'true';
      continue;
    }
    const val = eq >= 0 ? tok.slice(eq + 1) : argv[++i];
    if (val === undefined) throw new Error(`参数 --${key} 缺少值`);
    flags[key] = val;
  }
  return { flags, positionals };
}

function parseOffset(raw) {
  if (!raw) return [0, 0, 0];
  const parts = raw.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 3 || !parts.every(Number.isInteger)) {
    throw new Error(`--offset 须为三个逗号分隔整数 x,y,z，收到：${raw}`);
  }
  return parts;
}

async function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.length === 0 || rawArgs[0] === '--help' || rawArgs[0] === '-h') {
    console.log(HELP);
    return;
  }
  const sub = rawArgs[0];
  const { flags, positionals } = parseFlags(rawArgs.slice(1));

  if (sub === 'fixture') {
    const kind = positionals[0] ?? 'porch';
    if (!['porch', 'railing', 'cube', 'open-box'].includes(kind)) {
      throw new Error(`未知夹具：${kind}`);
    }
    const format = (flags.format ?? 'glb').toLowerCase();
    if (!['glb', 'obj'].includes(format)) {
      throw new Error(`不支持的夹具格式：${format}`);
    }
    if (!flags.out) throw new Error('fixture 子命令需要 --out <file>');
    const data =
      format === 'glb' ? createFixtureGlb(kind) : Buffer.from(createFixtureObj(kind).text, 'utf8');
    const out = writeNewBytes(flags.out, data);
    console.log(JSON.stringify({ ok: true, kind, format, out, bytes: data.byteLength }, null, 2));
    return;
  }

  if (sub === 'verify') {
    const targetArg = positionals[0];
    if (!targetArg) throw new Error('verify 子命令需要 .schem 文件路径');
    const target = assertSafePath(targetArg, '验证文件');
    const bytes = readFileSync(target);
    const doc = await decodeSchematic(new Uint8Array(bytes));
    const histogram = {};
    for (const b of doc.blocks) {
      histogram[b.state] = (histogram[b.state] ?? 0) + 1;
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          file: basename(target),
          size: doc.size,
          offset: doc.offset,
          dataVersion: doc.dataVersion,
          solidBlocks: doc.blocks.length,
          histogram: Object.fromEntries(
            Object.entries(histogram).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
          ),
        },
        null,
        2,
      ),
    );
    return;
  }

  if (sub === 'convert') {
    const inputArg = positionals[0];
    if (!inputArg) throw new Error('convert 子命令需要输入模型路径 (.glb 或 .obj)');
    if (!flags.out) throw new Error('convert 子命令需要 --out <out.schem>');
    const inputPath = assertSafePath(inputArg, '输入模型');
    if (!existsSync(inputPath)) throw new Error(`输入模型不存在：${inputPath}`);
    const raw = readFileSync(inputPath);
    const ext = extname(inputPath).toLowerCase();
    const format = flags.format ?? (ext === '.obj' ? 'obj' : 'glb');
    const targetMin = parseOffset(flags.offset);
    const allowedBlocks = flags.palette
      ? flags.palette
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    const maxCells = flags['max-cells'] ? Number(flags['max-cells']) : undefined;
    if (maxCells !== undefined && (!Number.isInteger(maxCells) || maxCells < 1)) {
      throw new Error(`--max-cells 须为正整数，收到：${flags['max-cells']}`);
    }

    const result = await convertModelToSchematic(new Uint8Array(raw), {
      name: basename(inputPath),
      format,
      scale: flags.scale !== undefined ? Number(flags.scale) : 1,
      targetMin,
      fillMode: flags.fill ?? 'auto',
      style: flags.style ?? 'default',
      allowedBlocks,
      budgets: maxCells ? { maxGridCells: maxCells } : undefined,
      sourceLicense: flags.license ?? 'user-supplied-offline',
    });

    const outPath = writeNewBytes(flags.out, result.bytes);
    const reportPath = flags.report
      ? writeNewBytes(flags.report, JSON.stringify(result.report, null, 2) + '\n')
      : null;
    console.log(
      JSON.stringify(
        {
          ok: true,
          out: outPath,
          reportOut: reportPath,
          bytes: result.bytes.byteLength,
          report: result.report,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (sub === 'rework-plan') {
    const reportArg = positionals[0];
    if (!reportArg) throw new Error('rework-plan 子命令需要转换报告 JSON 路径');
    const reportPath = assertSafePath(reportArg, '转换报告');
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    const [ox, oy, oz] = report.output?.offset ?? [0, 0, 0];
    const { width, length } = report.output?.size ?? { width: 1, length: 1 };
    const protectedZones =
      rawArgs.includes('--protect-ground') || flags['protect-ground'] === 'true'
        ? [{ min: [ox, oy, oz], max: [ox + width - 1, oy, oz + length - 1] }]
        : [];
    const blockId = flags.block ?? 'minecraft:stone_bricks';
    const plan = planLowConfidenceRework(report, {
      replacementBlock: { id: blockId },
      protectedZones,
      requestId: flags['request-id'] ?? 'voxel-low-confidence-rework',
    });
    const outPath = flags.out
      ? writeNewBytes(flags.out, JSON.stringify(plan, null, 2) + '\n')
      : null;
    console.log(JSON.stringify({ ...plan, out: outPath }, null, 2));
    return;
  }

  throw new Error(`未知子命令：${sub}（支持：convert、fixture、verify、rework-plan）`);
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err.message }, null, 2));
  process.exitCode = 1;
});
