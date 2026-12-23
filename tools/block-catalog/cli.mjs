import { verifyBlockCatalogContract } from './verifier.mjs';

const cmd = process.argv[2] ?? 'verify';
if (cmd === '--help' || cmd === '-h') {
  console.log(
    'OpenWorldForge 离线方块库 CLI (P1-22)\n\n用法:\n  node tools/block-catalog/cli.mjs verify\n',
  );
} else if (cmd === 'verify' || cmd === 'stats') {
  const res = verifyBlockCatalogContract();
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exitCode = 1;
} else {
  console.error(JSON.stringify({ ok: false, error: `未知子命令：${cmd}` }));
  process.exitCode = 1;
}
