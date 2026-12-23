// Standalone offline CLI for P1-19 bridge socket & Tower Bridge Java vs Bedrock 3DMR 122 comparison.
import {
  buildSyntheticTowerBridgeFixture,
  compareJavaAndBedrockTowerBridge,
  compareTowerBridgeTargets,
} from './arnis-compare.mjs';

const args = process.argv.slice(2);
const cmd = args[0] ?? 'audit-fixtures';

function parseAuditWorldArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      throw new Error(`参数 ${flag} 缺少取值`);
    }
    if (flag === '--java-dir') opts.javaDir = next;
    else if (flag === '--bedrock-mcworld') opts.bedrockMcworld = next;
    else if (flag === '--java-log') opts.javaLogPath = next;
    else if (flag === '--bedrock-log') opts.bedrockLogPath = next;
    else if (flag === '--java-use3d') opts.javaUse3d = parseBool(flag, next);
    else if (flag === '--bedrock-use3d') opts.bedrockUse3d = parseBool(flag, next);
    else throw new Error(`未知参数：${flag}`);
    i += 1;
  }
  return opts;
}

function parseBool(flag, value) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`参数 ${flag} 必须为 true 或 false`);
}

if (cmd === '--help' || cmd === '-h') {
  console.log(`OpenWorldForge 自适应桥梁检查 CLI (P1-19, 只读)

用法:
  node tools/bridge-inspector/cli.mjs audit-fixtures
  node tools/bridge-inspector/cli.mjs demo
  node tools/bridge-inspector/cli.mjs audit-worlds [--java-dir <dir>] [--bedrock-mcworld <file>] [--java-log <file>] [--bedrock-log <file>] [--java-use3d <true|false>] [--bedrock-use3d <true|false>]
`);
} else if (cmd === 'audit-fixtures' || cmd === 'demo') {
  const report = compareJavaAndBedrockTowerBridge(
    buildSyntheticTowerBridgeFixture('java'),
    buildSyntheticTowerBridgeFixture('bedrock-122'),
    { inputKind: 'synthetic_fixture' },
  );
  console.log(JSON.stringify(report, null, 2));
} else if (cmd === 'audit-worlds') {
  try {
    const opts = parseAuditWorldArgs(args.slice(1));
    const report = await compareTowerBridgeTargets(opts);
    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    console.error(
      JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }),
    );
    process.exitCode = 1;
  }
} else {
  console.error(JSON.stringify({ ok: false, error: `未知子命令：${cmd}` }));
  process.exitCode = 1;
}
