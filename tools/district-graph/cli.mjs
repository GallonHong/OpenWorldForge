import { verifyDistrictGraphContract } from './verifier.mjs';

const cmd = process.argv[2] ?? 'verify';
if (cmd !== 'verify') {
  console.log(JSON.stringify({ ok: false, error: `未知子命令：${cmd}` }));
  process.exit(1);
}

const report = verifyDistrictGraphContract();
console.log(JSON.stringify(report, null, 2));
if (!report.ok) process.exit(1);
