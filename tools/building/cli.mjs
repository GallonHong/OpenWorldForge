// Standalone Node 24 CLI for P1-15 offline building planner, validator, samples, and prompt drafts.
import { readFileSync } from 'node:fs';
import { planBuildingCandidate, validateBuildingCandidate } from './planner.mjs';
import { MCP_BUILDING_PROMPTS_DRAFT } from './prompts.mjs';
import { BUILDING_SAMPLES, SHOP_WINDOW_CONTRACT_CANDIDATE } from './samples.mjs';

const HELP = `OpenWorldForge 建筑规划器 CLI (P1-15, Node 24 stdlib)

用法:
  node tools/building/cli.mjs samples [id]       输出 3 套离线样本与规划结果
  node tools/building/cli.mjs plan <file.json>   从描述 JSON 生成 P1-15 v1 候选
  node tools/building/cli.mjs validate <file>    按 P1-15 v1 契约校验候选 JSON
  node tools/building/cli.mjs prompts            输出中文 MCP 提示词与工具说明草案
`;

function main() {
  const [cmd, arg] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log(HELP);
    return;
  }
  if (cmd === 'prompts') {
    console.log(JSON.stringify(MCP_BUILDING_PROMPTS_DRAFT, null, 2));
    return;
  }
  if (cmd === 'samples') {
    if (arg) {
      const sample = BUILDING_SAMPLES[arg];
      if (!sample)
        throw new Error(`未知样本：${arg}（可选：${Object.keys(BUILDING_SAMPLES).join(', ')}）`);
      console.log(
        JSON.stringify(
          {
            sample,
            contractCandidate:
              arg === 'shop-window-01' ? SHOP_WINDOW_CONTRACT_CANDIDATE : undefined,
            planResult: planBuildingCandidate(sample),
          },
          null,
          2,
        ),
      );
      return;
    }
    const all = Object.fromEntries(
      Object.entries(BUILDING_SAMPLES).map(([id, sample]) => [id, planBuildingCandidate(sample)]),
    );
    console.log(JSON.stringify(all, null, 2));
    return;
  }
  if (cmd === 'plan') {
    if (!arg) throw new Error('plan 子命令需要 JSON 输入文件路径');
    const input = JSON.parse(readFileSync(arg, 'utf8'));
    const res = planBuildingCandidate(input);
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }
  if (cmd === 'validate') {
    if (!arg) throw new Error('validate 子命令需要候选 JSON 文件路径');
    const candidate = JSON.parse(readFileSync(arg, 'utf8'));
    const res = validateBuildingCandidate(candidate);
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }
  throw new Error(`未知子命令：${cmd}`);
}

try {
  main();
} catch (err) {
  console.error(JSON.stringify({ ok: false, error: err.message }, null, 2));
  process.exitCode = 1;
}
