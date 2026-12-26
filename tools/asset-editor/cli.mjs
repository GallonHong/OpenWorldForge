import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_FIXTURE_PATH,
  loadSmartBridgeFixture,
  runOfflineS01S02Check,
  validateUpgradePayload,
} from './verifier.mjs';

function parseArgs(argv) {
  const args = [...argv];
  const cmd = args.shift() ?? 'demo';
  const opts = { json: false, fixture: DEFAULT_FIXTURE_PATH, input: undefined };
  while (args.length > 0) {
    const token = args.shift();
    if (token === '--json') {
      opts.json = true;
    } else if (token === '--fixture') {
      const val = args.shift();
      if (!val) throw new Error('--fixture 需要路径参数');
      opts.fixture = resolve(val);
    } else if (token === '--input') {
      const val = args.shift();
      if (!val) throw new Error('--input 需要文件路径');
      opts.input = resolve(val);
    } else if (token === '--help' || token === '-h') {
      return { cmd: 'help', opts };
    } else {
      throw new Error(`不支持的参数：${token}`);
    }
  }
  return { cmd, opts };
}

function usage() {
  return [
    '用法：node tools/asset-editor/cli.mjs <demo|verify-fixture|verify-upgrade> [选项]',
    '  demo             运行 S01–S02 固定小桥离线对照校验',
    '  verify-fixture   校验 contracts/smart-bridge.example.json 坐标与跨页计数',
    '  verify-upgrade   校验 --input <json> 升级预览或结果是否符合 P1-17 契约',
    '选项：--json  --fixture <path>  --input <path>',
  ].join('\n');
}

export function runCli(argv = process.argv.slice(2)) {
  const { cmd, opts } = parseArgs(argv);
  if (cmd === 'help') {
    return { text: usage(), data: null };
  }
  if (cmd === 'verify-fixture') {
    const data = loadSmartBridgeFixture(opts.fixture);
    return {
      data,
      text: opts.json
        ? JSON.stringify(data, null, 2)
        : `样本 ${data.fixture.assetId}@v${data.fixture.version} 校验通过：${data.measuredDeckCells} 格 / ${data.measuredDeckPages} 页`,
    };
  }
  if (cmd === 'verify-upgrade') {
    if (!opts.input) throw new Error('verify-upgrade 需要指定 --input <json>');
    const raw = JSON.parse(readFileSync(opts.input, 'utf8'));
    const data = validateUpgradePayload(raw);
    return {
      data,
      text: opts.json
        ? JSON.stringify(data, null, 2)
        : `升级契约校验通过：${data.assetId} v${data.fromVersion}->v${data.toVersion}，受影响实例 ${data.affectedCount} 个`,
    };
  }
  if (cmd === 'demo') {
    const data = runOfflineS01S02Check(opts.fixture);
    return {
      data,
      text: opts.json
        ? JSON.stringify(data, null, 2)
        : `S01–S02 离线验收通过：${data.fixture.assetId} (${data.fixture.deckCells} 格 / ${data.fixture.deckPages} 页)，A 保持 v1，B 升至 v2，缺失构件已拒绝。`,
    };
  }
  throw new Error(`未知子命令：${cmd}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const res = runCli();
    console.log(res.text);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
