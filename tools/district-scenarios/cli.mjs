// Standalone offline CLI for P1-20 Riverbend S07 equivalence & S08 dual-replica export.
import { verifyS07Equivalence, verifyS08DualReplicas } from './verifier.mjs';

const args = process.argv.slice(2);
const cmd = args[0] ?? 'verify-s07';

if (cmd === '--help' || cmd === '-h') {
  console.log(`OpenWorldForge 街区联动与跨分区交付 CLI (P1-20)

用法:
  node tools/district-scenarios/cli.mjs verify-s07
  node tools/district-scenarios/cli.mjs verify-s08 [--out-dir <dir>]
  node tools/district-scenarios/cli.mjs demo
`);
} else if (cmd === 'verify-s07' || cmd === 'demo') {
  const res = verifyS07Equivalence();
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exitCode = 1;
} else if (cmd === 'verify-s08') {
  const outIdx = args.indexOf('--out-dir');
  const outDir = outIdx >= 0 ? args[outIdx + 1] : undefined;
  const res = await verifyS08DualReplicas(outDir);
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exitCode = 1;
} else {
  console.error(JSON.stringify({ ok: false, error: `未知子命令：${cmd}` }));
  process.exitCode = 1;
}
