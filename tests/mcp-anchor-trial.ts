// Optional local blind run. An operator-provided stdio client gets only a
// natural-language task and the three tool replies, never a grant, map path,
// benchmark labels, or a way to confirm or persist a selection.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { writeFile, access } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

type Obj = Record<string, any>;
const allow: Record<string, string[]> = {
  observe: ['targetId'],
  point: ['targetId', 'candidateId', 'positive', 'negative', 'shared', 'autoFill'],
  review: ['candidateId', 'targetId'],
};
export async function runAnchorTrial(
  client: { call(name: string, input: Obj): Promise<Obj> },
  runner: string,
  task: string,
  output: string,
  frame: { bounds: number[][]; center: number[]; geometry: boolean; rounds: number },
) {
  // Do not start a paid client a second time for an existing receipt.
  if (
    await access(output).then(
      () => true,
      () => false,
    )
  )
    throw Error('Trial receipt already exists');
  const env: NodeJS.ProcessEnv = { OWF_BLIND_TASK: task };
  for (const key of [
    'SYSTEMROOT',
    'WINDIR',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'TEMP',
    'TMP',
    'DSH_HOME',
  ])
    if (process.env[key]) env[key] = process.env[key];
  const child = spawn(process.execPath, [resolve(runner)], {
    env,
    windowsHide: true,
    cwd: dirname(runner),
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const timer = setTimeout(() => child.kill(), 130000);
  const steps: Obj[] = [];
  let batchId: string | undefined,
    revision: number | undefined,
    points = 0;
  let final: Obj | undefined;
  child.stdin.on('error', () => {});
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (line.length > 32768) throw Error('Oversize trial request');
      const msg = JSON.parse(line);
      if (msg.done === true) {
        final = msg;
        break;
      }
      const { action, input } = msg;
      if (
        steps.length >= 12 ||
        !Object.hasOwn(allow, action) ||
        !input ||
        Object.keys(input).some((k) => !allow[action]!.includes(k)) ||
        (action === 'point' && (!batchId || !revision || ++points > 3))
      )
        throw Error('Outside blind trial scope');
      const result = await client.call('owf_run', {
        action,
        input: action === 'point' ? { ...input, batchId, revision, opId: randomUUID() } : input,
      });
      if (result.batchId) batchId = result.batchId;
      if (result.revision) revision = result.revision;
      const sanitized = { ...result };
      for (const k of ['batchId', 'revision', 'pngBase64', 'logs', 'next']) delete sanitized[k];
      steps.push({ action, input, result: sanitized });
      child.stdin.write(JSON.stringify(sanitized) + '\n');
    }
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    if (!final) child.kill();
    await writeFile(output, JSON.stringify({ frame, steps, final }, null, 2), { flag: 'wx' });
  }
  if (!final) throw Error('Trial client terminated');
  console.log(
    'Blind trial',
    steps.map((s) => s.action).join(' '),
    final.decision,
    final.usage?.calls,
  );
}
