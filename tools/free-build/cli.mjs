import { verifyFreeBuildContract } from './verifier.mjs';

const cmd = process.argv[2] ?? 'verify';
if (cmd === '--help' || cmd === '-h') {
  console.log(
    'OpenWorldForge 自由建造与双平台导出 CLI (P1-24)\n\n用法:\n  node tools/free-build/cli.mjs verify\n',
  );
} else if (cmd === 'verify' || cmd === 'demo') {
  const res = await verifyFreeBuildContract();
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exitCode = 1;
} else {
  console.error(JSON.stringify({ ok: false, error: `未知子命令：${cmd}` }));
  process.exitCode = 1;
}
