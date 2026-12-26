// Operator-only companion. Never register this as an MCP tool.
import { readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { join } from 'node:path';
const [dir, id] = process.argv.slice(2);
if (!dir || !/^(?:shop|riverbend)-\d+-\d+-\d+$/.test(id ?? ''))
  throw Error('需要审批目录和完整预览编号');
const bytes = await readFile(join(dir, id + '.json'));
const data = JSON.parse(bytes);
if (
  data.preview?.previewId !== id ||
  !['shop', 'riverbend'].includes(data.project) ||
  !id.startsWith(data.project + '-')
)
  throw Error('审批编号不匹配');
console.log(JSON.stringify(data, null, 2));
const terminal = createInterface({ input: process.stdin, output: process.stdout });
try {
  const line = await terminal.question('检查完整坐标和材料后，输入预览编号批准，其他输入取消。\n');
  if (line === id) {
    await writeFile(join(dir, id + '.approved'), bytes, { flag: 'wx', mode: 0o600 });
    console.log('已批准此候选，提交前仍需核对有效期。');
  } else console.log('未批准。');
} finally {
  terminal.close();
}
