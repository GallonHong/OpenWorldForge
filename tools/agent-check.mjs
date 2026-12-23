// Read the assignment from origin/main and progress from each assigned ref.
// Never check out code, execute a report, change a working file or push.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function field(text, name) {
  const lines = text.split(/\r?\n/).filter((line) => line.startsWith(name + ': '));
  if (lines.length !== 1) throw new Error('Expected one ' + name + ' field');
  return lines[0].slice(name.length + 2).trim();
}

export function assignment(text) {
  const round = field(text, 'Round'),
    revision = field(text, 'Revision'),
    state = field(text, 'State');
  if (
    !/^P\d+-\d+$/.test(round) ||
    !/^[1-9]\d*$/.test(revision) ||
    !['ACTIVE', 'PAUSED', 'DONE'].includes(state)
  )
    throw new Error('Invalid active round');
  const branches = {};
  for (const role of ['gemini', 'codex']) {
    const branch = field(text, role);
    if (
      !branch.startsWith('feature/' + round.toLowerCase() + '-') ||
      !/^feature\/[a-z0-9-]+$/.test(branch)
    )
      throw new Error('Invalid feature branch');
    branches[role] = branch;
  }
  if (branches.gemini === branches.codex) throw new Error('Branches must be distinct');
  return { round, revision, state, branches };
}

export function progress(report, revision) {
  if (report === null) return 'NEW';
  const status = field(report, 'Status');
  const rev = field(report, 'Revision');
  if (
    !/^[1-9]\d*$/.test(rev) ||
    Number(rev) > Number(revision) ||
    !['IN_PROGRESS', 'BLOCKED', 'READY_FOR_REVIEW'].includes(status)
  )
    throw new Error('Invalid progress');
  return rev === revision ? status : 'REVISED';
}

const git = (...args) =>
  execFileSync('git', args, {
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();

export function claim(file) {
  const token = randomUUID();
  try {
    writeFileSync(file, token, { flag: 'wx', mode: 0o600 });
    return token;
  } catch (e) {
    if (e.code === 'EEXIST') return null;
    throw e;
  }
}
export function release(file, token) {
  if (!token || readFileSync(file, 'utf8') !== token) throw new Error('Lock token mismatch');
  unlinkSync(file);
}

export function nextAssignment(active, previousStatus, nextText) {
  const current = assignment(active);
  if (current.state !== 'ACTIVE' || previousStatus !== 'READY_FOR_REVIEW')
    throw new Error('Finish the active assignment first');
  const next = assignment(nextText);
  if (
    field(active, 'Next') !== next.round ||
    next.round === current.round ||
    field(nextText, 'After') !== current.round
  )
    throw new Error('Unexpected next round');
  return next;
}

// Independent work must be explicitly listed by the active manifest. Keep
// --next's completed-handoff requirement for ordinary sequential rounds.
export function parallelAssignment(active, id, readRound) {
  if (!/^P\d+-\d+$/.test(id)) throw new Error('Invalid parallel round');
  const allowed = field(active, 'Parallel').split(/\s+/);
  if (!allowed.includes(id) || new Set(allowed).size !== allowed.length)
    throw new Error('Round not explicitly authorized');
  let current = assignment(active);
  let text = active;
  const visited = new Set([current.round]);
  for (const name of allowed) {
    if (
      current.state !== 'ACTIVE' ||
      !/^P\d+-\d+$/.test(name) ||
      field(text, 'Next') !== name ||
      visited.has(name)
    )
      throw new Error('Inactive or broken parallel chain');
    visited.add(name);
    text = readRound(name);
    const job = assignment(text);
    if (job.round !== name || field(text, 'After') !== current.round)
      throw new Error('Unexpected parallel round');
    if (name === id) return job;
    current = job;
  }
  throw new Error('Missing parallel assignment');
}

function check(role, action, token, next, parallel) {
  if (!['gemini', 'codex'].includes(role) || ![undefined, '--claim', '--release'].includes(action))
    throw new Error('Usage: node tools/agent-check.mjs gemini|codex [--claim | --release TOKEN]');
  const lock = resolve(git('rev-parse', '--git-common-dir'), 'owf-' + role + '.lock');
  if (action === '--release') {
    release(lock, token);
    return { role, released: true };
  }
  if (
    !/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)GallonHong\/OpenWorldForge(?:\.git)?$/i.test(
      git('remote', 'get-url', 'origin'),
    )
  )
    throw new Error('Unexpected origin');
  function fetchBranch(branch) {
    const ref = 'refs/remotes/origin/' + branch;
    git(
      'fetch',
      '--quiet',
      '--no-tags',
      '--no-recurse-submodules',
      'origin',
      'refs/heads/' + branch + ':' + ref,
    );
    return git('rev-parse', ref);
  }
  const main = fetchBranch('main');
  const active = git('show', main + ':.agents/ACTIVE.md');
  let job = assignment(active);
  function inspect(owner, { round, revision, branches }) {
    const branch = branches[owner],
      task = '.agents/tasks/' + round + '-' + owner + '.md',
      report = '.agents/reports/' + owner + '/' + round + '.md';
    if (!git('ls-tree', '--name-only', main, '--', task))
      throw new Error('Missing assignment ' + task);
    const head = git('ls-remote', '--heads', 'origin', 'refs/heads/' + branch)
      ? fetchBranch(branch)
      : null;
    const contents =
      head && git('ls-tree', '--name-only', head, '--', report)
        ? git('show', head + ':' + report)
        : null;
    return { branch, task, report, head, status: progress(contents, revision) };
  }
  if (parallel !== undefined && job.state === 'ACTIVE') {
    job = parallelAssignment(active, parallel, (id) =>
      git('show', main + ':.agents/rounds/' + id + '.md'),
    );
  }
  if (next && job.state === 'ACTIVE') {
    const id = field(active, 'Next');
    if (!/^P\d+-\d+$/.test(id)) throw new Error('Invalid next round');
    job = nextAssignment(
      active,
      inspect(role, job).status,
      git('show', main + ':.agents/rounds/' + id + '.md'),
    );
  }
  const { round, revision, state } = job;
  const result = { main, round, revision, state, role };
  if (state !== 'ACTIVE') return result;
  result.work = inspect(role, job);
  if (role === 'codex') result.peer = inspect('gemini', job);
  if (action === '--claim' && ['NEW', 'IN_PROGRESS', 'REVISED'].includes(result.work.status)) {
    result.token = claim(lock);
    if (!result.token) result.work.status = 'BUSY';
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    const next = args[1] === '--next';
    let parallel;
    if (next) args.splice(1, 1);
    else if (args[1] === '--parallel') {
      if (!args[2] || !/^P\d+-\d+$/.test(args[2])) throw new Error('Expected --parallel P1-N');
      parallel = args[2];
      args.splice(1, 2);
    }
    if (args.length !== (args[1] === '--release' ? 3 : args[1] === '--claim' ? 2 : 1))
      throw new Error('Expected ROLE [--next | --parallel P1-N] [--claim | --release TOKEN]');
    console.log(JSON.stringify(check(args[0], args[1], args[2], next, parallel), null, 2));
  } catch (error) {
    console.error('Handoff stopped:', error.message);
    process.exitCode = 1;
  }
}
