import { verifyPlacementReviewContract } from './verifier.mjs';

const cmd = process.argv[2] ?? 'verify';
if (cmd === '--help' || cmd === '-h') {
  console.log(
    'OpenWorldForge 仓库智能放置 CLI (P1-27)\n\n用法:\n  node tools/placement-review/cli.mjs verify\n',
  );
} else if (cmd === 'verify' || cmd === 'demo') {
  const res = verifyPlacementReviewContract();
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exitCode = 1;
} else {
  console.error(JSON.stringify({ ok: false, error: `未知子命令：${cmd}` }));
  process.exitCode = 1;
}
