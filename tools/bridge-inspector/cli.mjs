// Standalone offline CLI for P1-19 bridge socket & Tower Bridge Java vs Bedrock 3DMR 122 comparison.
import {
  buildSyntheticTowerBridgeFixture,
  compareJavaAndBedrockTowerBridge,
} from './arnis-compare.mjs';

const cmd = process.argv[2] ?? 'audit-fixtures';

if (cmd === '--help' || cmd === '-h') {
  console.log(`OpenWorldForge 自适应桥梁检查 CLI (P1-19, 只读)

用法:
  node tools/bridge-inspector/cli.mjs audit-fixtures
  node tools/bridge-inspector/cli.mjs demo
`);
} else if (cmd === 'audit-fixtures' || cmd === 'demo') {
  const report = compareJavaAndBedrockTowerBridge(
    buildSyntheticTowerBridgeFixture('java'),
    buildSyntheticTowerBridgeFixture('bedrock-122'),
  );
  console.log(JSON.stringify(report, null, 2));
} else {
  console.error(JSON.stringify({ ok: false, error: `未知子命令：${cmd}` }));
  process.exitCode = 1;
}
