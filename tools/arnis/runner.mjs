// Subprocess planner and isolated executor for pinned upstream Arnis CLI.
// Uses child_process.spawn with argument arrays (shell: false) and temp staging dirs.
import { spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmdirSync,
  rmSync,
  renameSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { ARNIS_UPSTREAM, assessTowerBridge } from './upstream.mjs';
import {
  assertSafeOutputPath,
  assertSafeWorldName,
  DEFAULT_BUDGET,
  inspectOsmFile,
  parseBbox,
  sha256Hex,
  validateBudget,
  validateFormat,
  validateGroundLevel,
  validateMode,
  validateProjection,
  validateTimeoutMs,
} from './validate.mjs';
import { verifyOutputTarget } from './verify.mjs';

/**
 * Build a validated, read-only execution plan for Arnis 00ca325c.
 * Never spawns a process or writes to disk.
 */
export function createPlan(options) {
  const offline = Boolean(options.offline ?? true);
  const format = validateFormat(options.format ?? 'java');
  const mode = validateMode(options.mode ?? (offline ? 'geo-only' : 'geo-terrain'));
  const projection = validateProjection(options.projection ?? 'local');
  const scale = Number(options.scale ?? 1);
  const groundLevel = validateGroundLevel(options.groundLevel ?? -62);
  const timeoutMs = validateTimeoutMs(options.timeoutMs ?? 180_000);
  const worldName = assertSafeWorldName(options.worldName ?? 'owf-arnis-sample');
  const use3d = Boolean(options.use3d ?? false);

  const inputInfo = options.inputFile ? inspectOsmFile(options.inputFile) : null;
  let bbox = null;
  if (options.bbox) {
    bbox = parseBbox(options.bbox);
  } else if (inputInfo?.derivedBounds) {
    bbox = inputInfo.derivedBounds;
  } else {
    throw new Error('必须提供 --bbox 或包含有效坐标边界的 --input 文件');
  }

  const budget = validateBudget(bbox, scale, options.budget ?? DEFAULT_BUDGET);
  const outputDir = options.outputDir
    ? assertSafeOutputPath(options.outputDir, { allowEmptyDir: true, forbidExisting: true })
    : null;

  const argv = buildArnisArgv({
    inputFile: inputInfo?.filePath ?? null,
    bbox,
    outputDir: outputDir ?? '<STAGING_DIR>',
    worldName,
    format,
    mode,
    projection,
    scale,
    groundLevel,
    offline,
    use3d,
  });

  const landmarkReport =
    options.preset === 'tower-bridge' || inputInfo?.stats?.wikidata?.includes('Q83125')
      ? assessTowerBridge({ use3d })
      : null;

  const deterministicSpec = {
    schema: 1,
    upstream: {
      repo: ARNIS_UPSTREAM.repo,
      commit: ARNIS_UPSTREAM.commit,
      version: ARNIS_UPSTREAM.version,
    },
    inputSha256: inputInfo?.sha256 ?? null,
    inputKind: inputInfo?.kind ?? null,
    bbox: {
      order: bbox.order,
      minLat: bbox.minLat,
      minLng: bbox.minLng,
      maxLat: bbox.maxLat,
      maxLng: bbox.maxLng,
    },
    projection,
    scale,
    groundLevelY: groundLevel,
    mode,
    format,
    offline,
    use3d,
    worldName,
    budget,
  };

  return {
    action: 'plan',
    execute: false,
    deterministicSpec,
    planDigest: sha256Hex(JSON.stringify(deterministicSpec)),
    input: inputInfo,
    outputDir,
    timeoutMs,
    argv,
    landmarkReport,
  };
}

export function buildArnisArgv({
  inputFile,
  bbox,
  outputDir,
  worldName,
  format,
  mode,
  projection,
  scale,
  groundLevel,
  offline,
  use3d,
}) {
  const args = [];
  if (inputFile) {
    args.push('--file', inputFile);
  }
  args.push('--bbox', bbox.arnisArg);
  args.push('--output-dir', outputDir);
  if (format === 'bedrock') {
    args.push('--bedrock');
  }
  args.push('--scale', String(scale));
  args.push('--mode', mode);
  args.push('--projection', projection);
  args.push('--ground-level', String(groundLevel));
  if (offline) {
    args.push('--offline');
    args.push('--christmas', 'off');
    args.push('--overture=false');
    args.push('--canopy-height=false');
    args.push('--measured-heights=false');
    args.push('--measured-trees=false');
    args.push('--measured-roofs=false');
  }
  if (!use3d) {
    args.push('--no-3d');
  }
  return args;
}

function runSubprocess(bin, argv, { cwd, timeoutMs, signal, env, maxOutputBytes = 16_384 } = {}) {
  return new Promise((resolvePromise) => {
    const startedAt = new Date().toISOString();
    const startMs = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let cancelled = false;
    let spawnError = null;
    let settled = false;
    let timer, onAbort, child;

    const finish = (code, exitSignal) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      const finishedAt = new Date().toISOString();
      resolvePromise({
        started: child?.pid !== undefined && spawnError === null,
        code,
        signal: exitSignal ?? null,
        timedOut,
        cancelled,
        spawnError,
        stdout: stdout.length > maxOutputBytes ? stdout.slice(-maxOutputBytes) : stdout,
        stderr: stderr.length > maxOutputBytes ? stderr.slice(-maxOutputBytes) : stderr,
        runtime: {
          startedAt,
          finishedAt,
          durationMs: Date.now() - startMs,
        },
      });
    };

    if (signal?.aborted) {
      cancelled = true;
      finish(null, 'ABORTED');
      return;
    }

    const useProcessGroup = process.platform !== 'win32';
    const terminateTree = (sig) => {
      try {
        if (useProcessGroup && child.pid) {
          process.kill(-child.pid, sig);
          return;
        }
      } catch {
        // Process group may already have exited; fall back to direct child kill.
      }
      try {
        child.kill(sig);
      } catch {
        // Ignore already-exited errors.
      }
    };

    try {
      child = spawn(bin, argv, {
        cwd,
        env: env ?? process.env,
        shell: false,
        windowsHide: true,
        detached: useProcessGroup,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      spawnError = err.message;
      finish(null, null);
      return;
    }

    onAbort = () => {
      cancelled = true;
      terminateTree('SIGTERM');
      setTimeout(() => {
        if (!settled) terminateTree('SIGKILL');
      }, 2000).unref();
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    timer =
      timeoutMs && timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            terminateTree('SIGTERM');
            setTimeout(() => {
              if (!settled) terminateTree('SIGKILL');
            }, 2000).unref();
          }, timeoutMs)
        : null;
    if (timer?.unref) timer.unref();

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > maxOutputBytes * 2) stdout = stdout.slice(-maxOutputBytes);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > maxOutputBytes * 2) stderr = stderr.slice(-maxOutputBytes);
    });
    child.on('error', (err) => {
      spawnError = err.message;
      finish(null, null);
    });
    child.on('close', (code, exitSignal) => {
      finish(code, exitSignal);
    });
  });
}

/**
 * Probe an Arnis binary's actual version and supported flags.
 */
export async function probeBinary(bin, { timeoutMs = 15_000, signal } = {}) {
  const versionRes = await runSubprocess(bin, ['--version'], { timeoutMs, signal });
  if (!versionRes.started) {
    return {
      available: false,
      bin,
      version: null,
      error: versionRes.spawnError,
      flags: [],
    };
  }
  const helpRes = await runSubprocess(bin, ['--help'], {
    timeoutMs,
    signal,
    maxOutputBytes: 256_000,
  });
  const helpText = `${helpRes.stdout}\n${helpRes.stderr}`;
  const flagMatches = [...new Set(helpText.match(/--[a-z][a-z0-9-]*/g) ?? [])].sort();
  return {
    available: versionRes.code === 0,
    bin,
    version: versionRes.stdout.trim() || versionRes.stderr.trim() || null,
    exitCode: versionRes.code,
    flagCount: flagMatches.length,
    flags: flagMatches,
    hasOfflineFlag: flagMatches.includes('--offline'),
    hasBedrockFlag: flagMatches.includes('--bedrock'),
    hasNo3dFlag: flagMatches.includes('--no-3d'),
    hasChristmasFlag: flagMatches.includes('--christmas'),
    hasWorldNameFlag: flagMatches.includes('--world-name'),
    hasOutputDirFlag: flagMatches.includes('--output-dir'),
  };
}

function moveDirectorySafe(src, dest) {
  try {
    renameSync(src, dest);
  } catch (err) {
    if (err.code === 'EXDEV') {
      cpSync(src, dest, { recursive: true, force: false, errorOnExist: true });
      rmSync(src, { recursive: true, force: true });
    } else {
      throw err;
    }
  }
}

function findProducedArtifact(stagingDir, worldName, format) {
  const entries = readdirSync(stagingDir);
  if (format === 'bedrock') {
    const exact = entries.find((e) => e.toLowerCase() === `${worldName.toLowerCase()}.mcworld`);
    if (exact) return join(stagingDir, exact);
    const any = entries.find((e) => e.toLowerCase().endsWith('.mcworld'));
    return any ? join(stagingDir, any) : null;
  }
  const exact = join(stagingDir, worldName);
  if (existsSync(exact) && statSync(exact).isDirectory()) return exact;
  for (const e of entries) {
    const full = join(stagingDir, e);
    if (statSync(full).isDirectory() && existsSync(join(full, 'level.dat'))) {
      return full;
    }
  }
  return null;
}

/**
 * Execute an Arnis plan inside an isolated temp staging directory.
 * Intermediate files are discarded on error/timeout/cancel and never touch existing outputDir.
 */
export async function executePlan(
  plan,
  { bin, execute = false, signal, env, skipProbe = false, verify = true } = {},
) {
  if (!execute) {
    throw new Error('拒绝隐式执行：请显式传入 --execute 才启动外部 Arnis 进程');
  }
  if (!bin) {
    throw new Error('必须指定 --bin <arnis-executable>');
  }
  if (!plan.outputDir) {
    throw new Error('执行模式必须指定安全的 --output-dir（拒绝默认写入玩家存档）');
  }
  const finalOutputDir = assertSafeOutputPath(plan.outputDir, {
    allowEmptyDir: true,
    forbidExisting: true,
  });

  const probe = skipProbe ? null : await probeBinary(bin, { signal });
  const stagingRoot = mkdtempSync(join(tmpdir(), 'owf-arnis-stage-'));
  const stagingOut = join(stagingRoot, 'out');
  const argv = plan.argv.map((item) =>
    item === plan.outputDir || item === '<STAGING_DIR>' ? stagingOut : item,
  );
  const { mkdirSync } = await import('node:fs');
  mkdirSync(stagingOut, { recursive: true });

  let proc;
  let artifactPath = null;
  let verification = null;
  let finalArtifactPath = null;
  try {
    proc = await runSubprocess(bin, argv, {
      cwd: stagingRoot,
      timeoutMs: plan.timeoutMs,
      signal,
      env: {
        ...(env ?? process.env),
        ...(plan.deterministicSpec.offline ? { ARNIS_OFFLINE: '1' } : {}),
      },
    });

    if (!proc.started || proc.timedOut || proc.cancelled || proc.code !== 0) {
      return {
        ok: false,
        stage: 'process',
        evidence: {
          cli_started: proc.started,
          files_found: false,
          semantic_readback: false,
        },
        probe,
        argv,
        process: proc,
        planDigest: plan.planDigest,
        deterministicSpec: plan.deterministicSpec,
        runtime: proc.runtime,
      };
    }

    artifactPath = findProducedArtifact(
      stagingOut,
      plan.deterministicSpec.worldName,
      plan.deterministicSpec.format,
    );
    if (!artifactPath) {
      return {
        ok: false,
        stage: 'artifact_lookup',
        error: `Arnis 返回退出码 0，但临时目录中未找到预期 ${plan.deterministicSpec.format} 产物`,
        evidence: {
          cli_started: true,
          files_found: false,
          semantic_readback: false,
        },
        probe,
        argv,
        process: proc,
        planDigest: plan.planDigest,
        deterministicSpec: plan.deterministicSpec,
        runtime: proc.runtime,
      };
    }

    if (verify) {
      verification = await verifyOutputTarget(artifactPath, plan.deterministicSpec.format, {
        cliStarted: true,
        extractColumns: plan.deterministicSpec.format === 'java',
      });
      if (!verification.ok) {
        return {
          ok: false,
          stage: 'verification',
          error: verification.error ?? '生成世界未通过回读',
          evidence: verification.evidence,
          probe,
          argv,
          process: proc,
          planDigest: plan.planDigest,
          deterministicSpec: plan.deterministicSpec,
          runtime: proc.runtime,
          verification,
        };
      }
    }

    // Re-check overwrite protection right before committing from staging to final outputDir.
    assertSafeOutputPath(finalOutputDir, { allowEmptyDir: true, forbidExisting: true });
    mkdirSync(dirname(finalOutputDir), { recursive: true });
    if (existsSync(finalOutputDir)) {
      // Refuse a directory that gained any content since the last check.
      rmdirSync(finalOutputDir);
    }
    moveDirectorySafe(stagingOut, finalOutputDir);
    const relName = artifactPath.slice(stagingOut.length + 1);
    finalArtifactPath = resolve(finalOutputDir, relName);
    if (verification) {
      if (verification.format === 'java') verification.worldDir = finalArtifactPath;
      else verification.mcworldPath = finalArtifactPath;
    }

    const deterministicManifest = {
      ...plan.deterministicSpec,
      toolVersion: probe?.version ?? null,
      planDigest: plan.planDigest,
      outputDigest: verification?.outputDigest ?? null,
      // Only the placement log is evidence of the generator using this model.
      // Standalone file verification cannot infer that from the palette alone.
      landmarkReport: plan.landmarkReport
        ? assessTowerBridge({ use3d: plan.deterministicSpec.use3d, placementLog: proc.stdout })
        : null,
    };

    return {
      ok: verification ? verification.ok : true,
      stage: 'completed',
      evidence: verification?.evidence ?? {
        cli_started: true,
        files_found: true,
        semantic_readback: false,
      },
      probe,
      argv,
      process: {
        started: proc.started,
        code: proc.code,
        signal: proc.signal,
        timedOut: proc.timedOut,
        cancelled: proc.cancelled,
        stderr: proc.stderr,
        stdout: proc.stdout,
      },
      finalOutputDir,
      finalArtifactPath,
      verification,
      deterministicManifest,
      manifestDigest: sha256Hex(JSON.stringify(deterministicManifest)),
      runtime: proc.runtime,
    };
  } finally {
    // Always clean up staging artifacts so failed/aborted runs leave zero leftovers.
    rmSync(stagingRoot, { recursive: true, force: true });
  }
}
