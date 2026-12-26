// Standalone CLI for P1-21 multi-selection verification.
import { verifyMultiSelectionContract } from './verifier.mjs';

const cmd = process.argv[2] ?? 'verify';
if (cmd === '--help' || cmd === '-h') {
  console.log(
    'OpenWorldForge 多选与带孔编辑 CLI (P1-21)\n\n用法:\n  node tools/multi-selection/cli.mjs verify\n',
  );
} else if (cmd === 'verify' || cmd === 'demo') {
  const result = verifyMultiSelectionContract();
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
} else {
  console.error(JSON.stringify({ ok: false, error: `未知子命令：${cmd}` }));
  process.exitCode = 1;
}
