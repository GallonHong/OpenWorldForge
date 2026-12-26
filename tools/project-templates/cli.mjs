import { verifyProjectTemplatesContract } from './verifier.mjs';

const cmd = process.argv[2] ?? 'verify';
if (cmd === '--help' || cmd === '-h') {
  console.log(
    'OpenWorldForge 新建工程与工作平面 CLI (P1-23)\n\n用法:\n  node tools/project-templates/cli.mjs verify\n',
  );
} else if (cmd === 'verify' || cmd === 'demo') {
  const res = verifyProjectTemplatesContract();
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exitCode = 1;
} else {
  console.error(JSON.stringify({ ok: false, error: `未知子命令：${cmd}` }));
  process.exitCode = 1;
}
