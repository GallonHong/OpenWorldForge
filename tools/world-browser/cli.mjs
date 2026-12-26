import { verifyWorldBrowserContract } from './verifier.mjs';

const cmd = process.argv[2] ?? 'verify';
if (cmd === '--help' || cmd === '-h') {
  console.log(
    'OpenWorldForge 整图只读总览 CLI (P1-25)\n\n用法:\n  node tools/world-browser/cli.mjs verify\n',
  );
} else if (cmd === 'verify' || cmd === 'bench') {
  const res = await verifyWorldBrowserContract();
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exitCode = 1;
} else {
  console.error(JSON.stringify({ ok: false, error: `未知子命令：${cmd}` }));
  process.exitCode = 1;
}
