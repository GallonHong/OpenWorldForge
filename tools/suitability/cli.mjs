import { verifySuitabilityContract } from './verifier.mjs';

const cmd = process.argv[2] ?? 'verify';
if (cmd === '--help' || cmd === '-h') {
  console.log(
    'OpenWorldForge 适宜性热图与评分 CLI (P1-26, 只读)\n\n用法:\n  node tools/suitability/cli.mjs verify\n',
  );
} else if (cmd === 'verify' || cmd === 'demo') {
  const res = verifySuitabilityContract();
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exitCode = 1;
} else {
  console.error(JSON.stringify({ ok: false, error: `未知子命令：${cmd}` }));
  process.exitCode = 1;
}
