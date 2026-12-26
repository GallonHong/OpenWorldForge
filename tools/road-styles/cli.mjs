// Standalone offline CLI for P1-18 road styles & cross-section checks.
import { verifyRoadStylesContract } from './verifier.mjs';

const args = process.argv.slice(2);
const cmd = args[0] ?? 'verify';

if (cmd === '--help' || cmd === '-h') {
  console.log(`OpenWorldForge 道路风格与横断面 CLI (P1-18)

用法:
  node tools/road-styles/cli.mjs verify
  node tools/road-styles/cli.mjs demo
`);
} else if (cmd === 'verify' || cmd === 'demo') {
  const result = verifyRoadStylesContract();
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
} else {
  console.error(JSON.stringify({ ok: false, error: `未知子命令：${cmd}` }));
  process.exitCode = 1;
}
